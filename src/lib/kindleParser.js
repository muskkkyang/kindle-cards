const CLIPPING_SEPARATOR =
  /^[ \t]*={8,}[ \t]*(?=\n(?:[ \t]*\n)*[^\n]+\n\s*-|\s*$)/gm;

function normalizeWhitespace(value) {
  return String(value || "")
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
}

function parseTitleLine(line) {
  const trimmed = normalizeWhitespace(line);
  const match = trimmed.match(/^(.*?)\s*[（(]([^()（）]+)[）)]$/);
  if (!match) return { title: trimmed || "未知书籍", author: "" };
  return { title: match[1].trim(), author: match[2].trim() };
}

function parseMetaLine(line) {
  const lower = line.toLowerCase();
  let type = "highlight";

  if (/note|笔记|备注/.test(lower)) type = "note";
  if (/bookmark|书签/.test(lower)) type = "bookmark";
  if (/highlight|标注|划线/.test(lower)) type = "highlight";

  const locationMatch = line.match(
    /(?:Location|位置|Loc\.)\s*[#＃]?\s*([\d,]+)(?:\s*[-–—]\s*([\d,]+))?/i,
  );
  const pageMatch = line.match(/(?:page|页码|第)\s*([\d,]+)/i);
  const dateMatch = line.match(/(?:Added on|添加于|加入于|创建于)\s*(.+)$/i);

  return {
    type,
    locationStart: locationMatch
      ? Number(locationMatch[1].replace(/,/g, ""))
      : null,
    locationEnd:
      locationMatch && locationMatch[2]
        ? Number(locationMatch[2].replace(/,/g, ""))
        : null,
    page: pageMatch ? pageMatch[1] : "",
    addedAtRaw: dateMatch ? dateMatch[1].trim() : "",
  };
}

function extractTagsAndComment(text) {
  const body = normalizeWhitespace(text);
  const tags = Array.from(
    body.matchAll(/#([\p{L}\p{N}_\-\u4e00-\u9fa5]+)/gu),
  ).map((match) => match[1]);
  const comment = normalizeWhitespace(
    body.replace(/#([\p{L}\p{N}_\-\u4e00-\u9fa5]+)/gu, " "),
  );
  return { tags: [...new Set(tags)], comment };
}

function makeFingerprint(memo) {
  return (
    "kc2:" +
    JSON.stringify([
      memo.title,
      memo.author,
      memo.type,
      memo.locationStart,
      memo.locationEnd,
      memo.page,
      memo.addedAtRaw,
      memo.quote || memo.rawNote,
    ])
  );
}

function legacyId(memo) {
  return [
    memo.title,
    memo.author,
    memo.locationStart ?? "",
    memo.locationEnd ?? "",
    normalizeWhitespace(memo.quote || memo.comment),
  ].join("|");
}

function shouldMerge(highlight, note) {
  if (!highlight || !note) return false;
  if (highlight.title !== note.title || highlight.author !== note.author)
    return false;
  if (highlight.locationStart != null && note.locationStart != null) {
    return (
      note.locationStart >= highlight.locationStart &&
      note.locationStart <= (highlight.locationEnd ?? highlight.locationStart)
    );
  }
  if (highlight.page && note.page) {
    return highlight.page === note.page;
  }
  return false;
}

function noteQuality(entry) {
  const parsed = extractTagsAndComment(entry.rawNote);
  const chineseCharacters = (parsed.comment.match(/[\u3400-\u9fff]/g) || [])
    .length;
  const words = parsed.comment.split(/\s+/).filter(Boolean).length;
  return (
    chineseCharacters * 3 +
    parsed.comment.length +
    words * 2 +
    parsed.tags.length * 4
  );
}

export function parseKindleClippings(rawText) {
  const chunks = normalizeWhitespace(rawText).split(CLIPPING_SEPARATOR);
  const entries = [];

  for (const chunk of chunks) {
    const lines = normalizeWhitespace(chunk).split("\n");
    if (lines.length < 3) continue;

    const { title, author } = parseTitleLine(lines[0]);
    const meta = parseMetaLine(lines[1]);
    const content = normalizeWhitespace(lines.slice(2).join("\n"));
    if (!content) continue;

    entries.push({
      id: "",
      sourceRecords: [chunk.trim()],
      title,
      author,
      type: meta.type,
      quote: meta.type === "highlight" ? content : "",
      rawNote: meta.type === "note" ? content : "",
      comment: "",
      tags: [],
      locationStart: meta.locationStart,
      locationEnd: meta.locationEnd,
      page: meta.page,
      addedAtRaw: meta.addedAtRaw,
    });
  }

  const memos = [];
  const usedNotes = new Set();

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry.type !== "highlight") continue;

    const memo = { ...entry };
    const noteIndexes = [];
    for (
      let candidateIndex = index + 1;
      candidateIndex < entries.length;
      candidateIndex += 1
    ) {
      const candidate = entries[candidateIndex];
      if (candidate.type === "highlight") break;
      if (
        candidate.type === "note" &&
        !usedNotes.has(candidateIndex) &&
        shouldMerge(entry, candidate)
      ) {
        noteIndexes.push(candidateIndex);
      }
    }

    if (noteIndexes.length > 0) {
      noteIndexes.forEach((noteIndex) => usedNotes.add(noteIndex));
      memo.sourceRecords.push(
        ...noteIndexes.flatMap((i) => entries[i].sourceRecords),
      );
      const bestNoteIndex = noteIndexes.reduce((best, current) =>
        noteQuality(entries[current]) > noteQuality(entries[best])
          ? current
          : best,
      );
      const parsed = extractTagsAndComment(entries[bestNoteIndex].rawNote);
      const tags = noteIndexes.flatMap(
        (noteIndex) => extractTagsAndComment(entries[noteIndex].rawNote).tags,
      );
      memo.rawNote = entries[bestNoteIndex].rawNote;
      memo.comment = parsed.comment;
      memo.tags = [...new Set(tags)];
    }

    memo.id = makeFingerprint(memo);
    memos.push(memo);
  }

  entries.forEach((entry, index) => {
    if (entry.type !== "note" || usedNotes.has(index)) return;
    const parsed = extractTagsAndComment(entry.rawNote);
    const memo = {
      ...entry,
      quote: "",
      comment: parsed.comment,
      tags: parsed.tags,
    };
    memo.id = makeFingerprint(memo);
    memos.push(memo);
  });

  const seen = new Map();
  return memos.filter((memo) => {
    const n = seen.get(memo.id) || 0;
    seen.set(memo.id, n + 1);
    if (n) memo.id += ":" + n;
    return true;
  });
}

export function mergeMemos(
  existing,
  incoming,
  importedAt = new Date().toISOString(),
) {
  const byId = new Map(existing.map((memo) => [memo.id, memo]));
  let added = 0;
  let updated = 0;

  const aliases = new Map(
    existing.filter((m) => m.sourceId).map((m) => [m.sourceId, m.id]),
  );
  for (const m of existing) {
    if (m.locationStart != null || !m.sourceRecords?.length) continue;
    const meta = parseMetaLine(m.sourceRecords[0].split("\n")[1] || "");
    if (meta.locationStart != null && m.id.startsWith("kc2:")) {
      try {
        const parts = JSON.parse(m.id.slice(4));
        parts[3] = meta.locationStart;
        parts[4] = meta.locationEnd;
        aliases.set("kc2:" + JSON.stringify(parts), m.id);
      } catch {
        /* nonstandard legacy identity */
      }
    }
  }
  const candidates = new Map();
  for (const m of incoming) {
    const id = legacyId(m);
    candidates.set(id, (candidates.get(id) || 0) + 1);
  }
  for (const memo of incoming) {
    const oldId = legacyId(memo);
    const legacy = byId.get(oldId);
    const match =
      legacy &&
      !legacy.sourceId &&
      candidates.get(oldId) === 1 &&
      (legacy.page || "") === (memo.page || "") &&
      (!legacy.type || legacy.type === memo.type) &&
      (!legacy.addedAtRaw || legacy.addedAtRaw === memo.addedAtRaw);
    const current =
      byId.get(aliases.get(memo.id) ?? memo.id) || (match ? legacy : null);
    if (current) {
      const next = {
        ...current,
        ...memo,
        id: current.id,
        sourceId: current.id === memo.id ? current.sourceId : memo.id,
        sourceRecords: memo.sourceRecords
          ? [
              ...new Set([
                ...(current.sourceRecords || []),
                ...memo.sourceRecords,
              ]),
            ]
          : current.sourceRecords,
        favorite: current.favorite || false,
        importedAt: current.importedAt,
      };
      // Explicit local edits win; keep the latest raw Kindle note alongside them.
      for (const field of current.editedFields || []) {
        if (["quote", "comment", "tags"].includes(field))
          next[field] = current[field];
      }
      if (
        current.rawNote !== undefined &&
        !current.editedFields?.includes("comment")
      ) {
        const previousSource = extractTagsAndComment(current.rawNote);
        if (current.comment !== previousSource.comment)
          next.comment = current.comment;
      }
      const changed = [
        "title",
        "author",
        "quote",
        "comment",
        "tags",
        "locationStart",
        "locationEnd",
        "page",
        "addedAtRaw",
        "sourceId",
        "sourceRecords",
        "rawNote",
      ].some(
        (key) => JSON.stringify(current[key]) !== JSON.stringify(next[key]),
      );
      if (changed) {
        next.importedAt = importedAt;
        byId.set(current.id, next);

        updated += 1;
      }
      continue;
    }
    const inserted = {
      ...memo,
      importedAt,
      favorite: false,
    };
    byId.set(memo.id, inserted);

    added += 1;
  }

  return { memos: Array.from(byId.values()), added, updated };
}
