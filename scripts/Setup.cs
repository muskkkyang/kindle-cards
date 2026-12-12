using System;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Drawing;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Threading.Tasks;
using System.Collections.Generic;
using System.Text.RegularExpressions;

static class Cards {
    static string PathIn(string dir,string relative) { return Path.Combine(dir,relative); }
    static string Home = PathIn(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),@"Programs\Kindle Cards\DesktopApp");
    static string Previous=Path.GetDirectoryName(Home);
    static string Desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
    static string Run(string dir,string args) {
        var info=new ProcessStartInfo(PathIn(dir,@"runtime\node.exe"),args);
        info.WorkingDirectory=dir;
        info.UseShellExecute=false;
        info.CreateNoWindow=true;
        info.RedirectStandardOutput=true;
        info.StandardOutputEncoding=System.Text.Encoding.UTF8;
        using(var proc=Process.Start(info)){
            if(!proc.WaitForExit(30000)){proc.Kill();throw new Exception("启动时间过长，请稍后重试。");}
            string output=proc.StandardOutput.ReadToEnd();
            if(proc.ExitCode!=0) throw new Exception("组件检查失败，请重新安装完整版本。");
            return output;
        }
    }
    static string Launch(bool open) {
        string versions=PathIn(Home,"versions");
        foreach(string dir in Directory.GetDirectories(versions).OrderByDescending(x=>Directory.GetLastWriteTimeUtc(x))){
            if(!Regex.IsMatch(Path.GetFileName(dir),@"^\d+\.\d+\.\d+(-[a-zA-Z0-9.-]+)?$") || !File.Exists(PathIn(dir,"desktop.mjs")))continue;
            Dictionary<string,object> data;
            try{
                var raw=Run(dir,"desktop.mjs --installed --no-open");
                data=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(raw);
                if(!Regex.IsMatch((string)data["url"],@"^http://127\.0\.0\.1:431[0-9]/$"))continue;
            }catch{continue;}
            if(open){
                if(((System.Collections.ICollection)data["failures"]).Count>0)MessageBox.Show("最新版本未能启动，将打开可用版本 "+data["version"]+"。","Kindle Cards");
                Process.Start(new ProcessStartInfo((string)data["url"]){UseShellExecute=true});
            }
            return (string)data["version"];
        }
        throw new Exception("找不到能正常启动的版本。请关闭旧版后重新运行安装程序。");
    }
#if !LAUNCHER
    [DllImport("cabinet.dll",SetLastError=true)] static extern bool CreateDecompressor(uint algorithm,IntPtr alloc,out IntPtr handle);
    [DllImport("cabinet.dll",SetLastError=true)] static extern bool Decompress(IntPtr handle,byte[] data,UIntPtr size,byte[] result,UIntPtr max,out UIntPtr written);
    [DllImport("cabinet.dll")] static extern bool CloseDecompressor(IntPtr handle);
    static byte[] Resource(string name){
        using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
        using(var buffer=new MemoryStream()){stream.CopyTo(buffer);return buffer.ToArray();}
    }
    static void Extract(string stage){
        IntPtr handle;
        if(!CreateDecompressor(5,IntPtr.Zero,out handle))throw new Exception("当前 Windows 版本不支持安装包解压。");
        var bytes=new byte[Build.Length];
        try{
            byte[] payload=Resource("payload");
            UIntPtr n;
            if(!Decompress(handle,payload,(UIntPtr)payload.Length,bytes,(UIntPtr)bytes.Length,out n)||n.ToUInt64()!=(ulong)bytes.Length)
                throw new Exception("安装包解压失败，请重新获取安装文件。");
        }finally{CloseDecompressor(handle);}
        using(var sha=SHA256.Create())
            if(BitConverter.ToString(sha.ComputeHash(bytes)).Replace("-","").ToLowerInvariant()!=Build.Digest)throw new Exception("安装包完整性检查未通过。");
        using(var zip=new ZipArchive(new MemoryStream(bytes),ZipArchiveMode.Read)){
            foreach(var entry in zip.Entries){
                var file=Path.GetFullPath(PathIn(stage,entry.FullName));
                if(!file.StartsWith(stage+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new InvalidDataException();
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                entry.ExtractToFile(file);
            }
        }
    }
    static void CopyData(string source,string target){
        Directory.CreateDirectory(target);
        foreach(string file in Directory.GetFiles(source))File.Copy(file,PathIn(target,Path.GetFileName(file)));
        foreach(string sub in Directory.GetDirectories(source))
            if((File.GetAttributes(sub)&FileAttributes.ReparsePoint)==0)CopyData(sub,PathIn(target,Path.GetFileName(sub)));
    }
    static void ActivateDirectory(string source,string target){
        for(int retry=0;;retry++){
            try{Directory.Move(source,target);return;}
            catch(IOException){if(retry>=30||Directory.Exists(target))throw;System.Threading.Thread.Sleep(200);}
            catch(UnauthorizedAccessException){if(retry>=30)throw;System.Threading.Thread.Sleep(200);}
        }
    }
    static void Install(Action<string> report){
        var versions=PathIn(Home,"versions");
        Directory.CreateDirectory(versions);
        using(var guard=File.Open(PathIn(Home,"setup.lock"),FileMode.OpenOrCreate,FileAccess.Write,FileShare.None)){
            var stage=PathIn(versions,".install-"+Guid.NewGuid().ToString("N").Substring(0,12));
            var dest=PathIn(versions,Build.Version);
            var marker=PathIn(dest,"installed.sha256");
            if(!(File.Exists(marker)&&File.ReadAllText(marker)==Build.Digest&&File.Exists(PathIn(dest,@"runtime\node.exe"))&&File.Exists(PathIn(dest,@"dist\index.html"))&&File.Exists(PathIn(dest,"desktop.mjs")))){
            Directory.CreateDirectory(stage);
            try{
                report("正在解压并校验文件…");
                Extract(stage);
                if(Build.Update){
                    var candidates=Directory.GetDirectories(versions).Select(x=>PathIn(x,@"runtime\node.exe")).Concat(new[]{PathIn(Previous,@"bookshelf-20261024\runtime\node.exe"),PathIn(Home,"node.exe")});
                    var runtime=PathIn(stage,@"runtime\node.exe");
                    foreach(var candidate in candidates){
                        if(!File.Exists(candidate))continue;
                        using(var sha=SHA256.Create())
                        using(var input=File.OpenRead(candidate)){
                            if(BitConverter.ToString(sha.ComputeHash(input)).Replace("-","").ToLowerInvariant()!=Build.Runtime)continue;
                            input.Position=0;
                            using(var output=File.Create(runtime))input.CopyTo(output);
                            break;
                        }
                    }
                    if(!File.Exists(runtime))throw new Exception("未找到匹配的旧版运行组件，请使用完整版安装程序。");
                }
                report("正在检查启动组件…");
                Run(stage,"--input-type=module -e \"import './server.mjs';import './desktop.mjs'\"");
                var library=PathIn(Home,"library");
                var old=PathIn(Previous,@"bookshelf-20261024\data\screenshots");
                if(!Directory.Exists(library)){
                    var temporary=PathIn(Home,".library-"+Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(temporary);
                    if(Previous==Path.GetDirectoryName(Home)&&Directory.Exists(old))CopyData(old,PathIn(temporary,"screenshots"));
                    Directory.Move(temporary,library);
                }
                File.WriteAllText(PathIn(stage,"installed.sha256"),Build.Digest);
                if(Directory.Exists(dest)){
                    var prior=PathIn(versions,".previous-"+Guid.NewGuid().ToString("N"));
                    ActivateDirectory(dest,prior);
                    try{ActivateDirectory(stage,dest);}catch{Directory.Move(prior,dest);throw;}
                    try{Directory.Delete(prior,true);}catch(IOException){}
                }else ActivateDirectory(stage,dest);
            }finally{if(Directory.Exists(stage))Directory.Delete(stage,true);}
            }
            report("正在更新桌面快捷方式…");
            var app=PathIn(Home,"KindleCards.exe");
            string next=app+".new";
            File.WriteAllBytes(next,Resource("app"));
            if(File.Exists(app))File.Replace(next,app,null);else File.Move(next,app);
            var link=PathIn(Desktop,"Kindle Cards.lnk");
            var backup=PathIn(Home,"Previous shortcut.lnk");
            if(File.Exists(link)&&!File.Exists(backup))File.Copy(link,backup);
            dynamic shell=Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
            dynamic shortcut=shell.CreateShortcut(link);
            shortcut.TargetPath=app;
            shortcut.Arguments="";
            shortcut.WorkingDirectory=Home;
            shortcut.IconLocation=app+",0";
            shortcut.Description="打开 Kindle Cards 最新可用版本";
            shortcut.Save();
            if(!string.Equals((string)shell.CreateShortcut(link).TargetPath,app,StringComparison.OrdinalIgnoreCase))throw new Exception("桌面入口未更新。");
        }
    }
    static void ShowInstaller(){
        var f=new Form{Text="Kindle Cards",Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath),ClientSize=new Size(470,280),BackColor=Color.FromArgb(250,248,242),StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,Font=new Font("Microsoft YaHei UI",10),AutoScaleMode=AutoScaleMode.Dpi};
        var green=Color.FromArgb(28,74,61);
        bool existing=Build.Update||Directory.Exists(Home)||Directory.Exists(PathIn(Path.GetDirectoryName(Home),"bookshelf-20261024"));
        var title=new Label{Text="Kindle Cards",Font=new Font("Georgia",25,FontStyle.Bold),ForeColor=green,Location=new Point(29,22),AutoSize=true};
        var hint=new Label{Text="Windows 版    /    "+Build.Version+"    ·    正式版",Location=new Point(31,75),AutoSize=true,ForeColor=Color.DimGray};
        var status=new Label{Text="安装后自动打开。下次双击桌面上的 Kindle Cards 即可。\n旧版资料会保留。首次迁移建议先导出完整备份。",Location=new Point(31,116),Size=new Size(416,65),ForeColor=Color.FromArgb(41,48,44)};
        var bar=new ProgressBar{Location=new Point(34,183),Size=new Size(400,4),Style=ProgressBarStyle.Marquee,Visible=false};
        var button=new Button{Text=existing?"更新并打开":"安装并打开",BackColor=green,ForeColor=Color.White,FlatStyle=FlatStyle.Flat,Location=new Point(33,204),Size=new Size(402,48),Cursor=Cursors.Hand};
        button.FlatAppearance.BorderSize=0;
        f.Controls.AddRange(new Control[]{title,hint,status,bar,button});
        f.AcceptButton=button;
        f.FormClosing+=(o,e)=>{if(!button.Enabled)e.Cancel=true;};
        button.Click+=async(o,e)=>{
            button.Enabled=false;button.Text="请稍候";bar.Visible=true;
            try{
                await Task.Run(()=>Install(t=>f.Invoke(new Action(()=>status.Text=t))));
                status.Text="正在打开阅读资料库…";
                await Task.Run(()=>Launch(true));
                button.Enabled=true;f.Close();
            }catch(Exception error){status.Text="未能完成安装。"+error.Message;button.Enabled=true;button.Text="重新尝试";bar.Visible=false;}
        };
        Application.Run(f);
    }
#endif
    [STAThread] static int Main(string[] args){
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        try{
#if LAUNCHER
            Home=Path.GetDirectoryName(Application.ExecutablePath);
            Launch(true);
#else
            if(args.Length==1&&args[0]=="--verify"){
                var test=PathIn(Path.GetDirectoryName(Application.ExecutablePath),"qa-"+Guid.NewGuid().ToString("N").Substring(0,8));
                Previous=PathIn(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),@"AppData\Local\Programs\Kindle Cards");Home=PathIn(test,"App");Desktop=PathIn(test,"Desktop");Directory.CreateDirectory(Desktop);
                Install(t=>{});
                if(Launch(false)!=Build.Version)throw new Exception("Version mismatch");
                File.WriteAllText(Path.ChangeExtension(Application.ExecutablePath,".check"),"OK "+Build.Version+" "+test);
            }else ShowInstaller();
#endif
            return 0;
        }catch(Exception ex){
#if !LAUNCHER
            if(args.Length==1&&args[0]=="--verify"){File.WriteAllText(Path.ChangeExtension(Application.ExecutablePath,".check"),ex.ToString());return 1;}
#endif
            MessageBox.Show(ex.Message,"Kindle Cards",MessageBoxButtons.OK,MessageBoxIcon.Warning);return 1;
        }
    }
}
