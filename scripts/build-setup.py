"""Build a standalone Windows x64 installer using the Windows Compression API."""
import ctypes as c
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import zipfile
import os
import tempfile

root = Path(__file__).resolve().parents[1]
os.chdir(root)
stage = Path(sys.argv[1]).resolve()
out = Path(sys.argv[2]).resolve()
update='--update' in sys.argv
runtime_hash=hashlib.sha256((stage/'runtime/node.exe').read_bytes()).hexdigest()
version = json.loads(Path('package.json').read_text())['version']
out.mkdir(exist_ok=True, parents=True)
compiler = Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
def compress(data):
    api = c.WinDLL('cabinet', use_last_error=True)
    handle = c.c_void_p()
    if not api.CreateCompressor(5, None, c.byref(handle)):
        raise c.WinError(c.get_last_error())
    try:
        buf = c.create_string_buffer(len(data)+1024*1024)
        size = c.c_size_t()
        if not api.Compress(handle,data,c.c_size_t(len(data)),buf,c.c_size_t(len(buf)),c.byref(size)):
            raise c.WinError(c.get_last_error())
        return buf.raw[:size.value]
    finally:
        api.CloseCompressor(handle)
def compile_app(target,*extra):
    subprocess.run([str(compiler),'/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001','/win32icon:assets\\kindle-cards-icon.ico','/r:System.IO.Compression.dll','/r:System.IO.Compression.FileSystem.dll','/r:System.Web.Extensions.dll','/out:'+str(target),*extra,str(root/'scripts/Setup.cs')],check=True)

with tempfile.TemporaryDirectory(dir=out) as folder:
    temp=Path(folder)
    archive=temp/'payload.zip'
    with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_STORED) as z:
        for name in ('runtime/node.exe','runtime/NODE-LICENSE'):
            if not(update and name=='runtime/node.exe'):z.write(stage/name,name)
        for name in ('server.mjs','package.json','src/lib/kindleParser.js'):
            z.write(name)
        z.write('scripts/desktop.mjs','desktop.mjs')
        for p in [*Path('dist').rglob('*'), *Path('src/lib').glob('*.mjs'), *Path('scripts').glob('*.ps1')]:
            if p.is_file() and (p.suffix!='.ps1' or p.name.startswith(('read-kindle','scan-kindle','ocr-screenshot'))):
                z.write(p)
        for p in (stage/'node_modules').rglob('*'):
            rel=p.relative_to(stage)
            if rel.parts[1] in {'lucide-react','html-to-image','react','react-dom','scheduler','.bin'}:
                if p.name.lower() in ('license','license.md','license.txt'):z.write(p,rel)
                continue
            if p.is_file() and not p.name.endswith(('.map','.d.ts','.ts','.tsx')):z.write(p,rel)
    data=archive.read_bytes()
    target=temp/'payload.bin'
    target.write_bytes(compress(data))
    print('payload',len(data),target.stat().st_size,flush=True)
    launcher=temp/'KindleCards.exe'
    compile_app(launcher,'/define:LAUNCHER')
    meta=temp/'Build.cs'
    meta.write_text('static class Build {public const string Runtime="'+runtime_hash+'";public static readonly bool Update='+str(update).lower()+';public const int Length='+str(len(data))+'; public const string Version="'+version+'";public const string Digest="'+hashlib.sha256(data).hexdigest()+'";}')
    exe=out/(('KindleCards-Update-' if update else 'KindleCards-Setup-')+version+'.exe')
    compile_app(exe,'/resource:'+str(target)+',payload','/resource:'+str(launcher)+',app',str(meta))
    Path(str(exe)+'.sha256').write_text(hashlib.sha256(exe.read_bytes()).hexdigest()+' *'+exe.name+'\n')
    print(exe,exe.stat().st_size)
