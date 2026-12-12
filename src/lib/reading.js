// A projection only. Never write inferred associations into the raw vault.
function time(raw) {
  const m = raw?.match(
    /(\d{4})年(\d+)月(\d+)日.*?(上午|下午)?\s*(\d+):(\d+):(\d+)/,
  );
  if (!m) return Date.parse(raw);
  const [, y, mo, d, ampm, h, min, s] = m;
  return Date.UTC(
    +y,
    +mo - 1,
    +d,
    ampm ? (+h % 12) + (ampm === "下午" ? 12 : 0) : +h,
    +min,
    +s,
  );
}
export function readingView(rows) {
  const notes = new Map(),
    highlights = new Map(),
    hidden = new Set(),
    display = new Map();
  const grouped = (map, k, v) => {
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(v);
  };
  for (const m of rows) {
    const book = JSON.stringify([m.title, m.author]);
    const t = time(m.addedAtRaw);
    if (!Number.isFinite(t) || m.locationStart == null) continue;
    if (m.type === "highlight") grouped(highlights, book, { m, t });
    if (
      m.type === "note" &&
      !m.favorite &&
      !m.editedFields?.length &&
      m.sourceRecords?.length
    )
      grouped(notes, JSON.stringify([book, m.locationStart]), { m, t, book });
  }
  for (const list of notes.values()) {
    list.sort((a, b) => a.t - b.t);
    for (let i = 0; i < list.length;) {
      const first = list[i];
      let j = i + 1;
      while (j < list.length && list[j].t - list[j - 1].t <= 12000) j++;
      const entries = list.slice(i, j);
      i = j;
      const last = entries.at(-1);
      const candidates = (highlights.get(first.book) || []).filter(
        ({ m, t }) => {
          const loc = first.m.locationStart,
            end = m.locationEnd ?? m.locationStart;
          return (
            loc >= m.locationStart &&
            loc <= end + 1 &&
            Math.min(Math.abs(t - first.t), Math.abs(t - last.t)) <= 30000
          );
        },
      );
      const sequence =
        entries.length >= 3 &&
        entries.slice(1).some(({ m }, n) => {
          const prev = entries[n].m.comment;
          return (
            prev &&
            m.comment &&
            (prev.startsWith(m.comment) ||
              m.comment.startsWith(prev) ||
              /^[a-z]+$/i.test(prev))
          );
        });
      if (
        !sequence &&
        entries.length > 1 &&
        !(
          entries.length === 2 &&
          (last.m.comment.startsWith(first.m.comment) ||
            (/^[a-z]{1,8}$/i.test(first.m.comment) &&
              /[\u3400-\u9fff]/.test(last.m.comment)))
        )
      )
        continue;
      if (!sequence && candidates.length !== 1) continue;
      const anchor = candidates.length === 1 ? candidates[0].m : last.m;
      if (
        display.has(anchor.id) ||
        (anchor !== last.m &&
          anchor.comment &&
          !anchor.editedFields?.includes("comment") &&
          anchor.comment !== last.m.comment)
      )
        continue;
      const versions = entries.map((x) => x.m);
      const linked = {
        ...anchor,
        comment: anchor.editedFields?.includes("comment")
          ? anchor.comment
          : last.m.comment,
        tags: anchor.editedFields?.includes("tags")
          ? anchor.tags
          : [...new Set([...anchor.tags, ...last.m.tags])],
        sourceRecords: [
          ...(anchor === last.m ? [] : anchor.sourceRecords || []),
          ...versions.flatMap((m) => m.sourceRecords),
        ],
        draftCount: versions.length,
      };
      display.set(anchor.id, linked);
      for (const n of versions) if (n !== anchor) hidden.add(n.id);
    }
  }
  return rows
    .filter((m) => !hidden.has(m.id))
    .map((m) => {
      if (display.has(m.id)) return display.get(m.id);
      if (
        m.type !== "highlight" ||
        m.editedFields?.includes("comment") ||
        !(m.sourceRecords?.length >= 4)
      )
        return m;
      const inputs = m.sourceRecords
        .slice(1)
        .map((s) => s.split("\n").slice(2).join("\n").trim());
      const last = inputs.at(-1);
      if (
        !last ||
        last.includes("#") ||
        /[\u3400-\u9fff][a-z]+$/i.test(last) ||
        !inputs.includes(m.comment)
      )
        return m;
      if (!inputs.slice(1).some((v, i) => v.startsWith(inputs[i]))) return m;
      return last === m.comment ? m : { ...m, comment: last };
    });
}
