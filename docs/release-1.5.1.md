## Kindle Cards 1.5.1

**Windows x64** · 已有 1.4 或 1.5 测试版的用户可先运行 **KindleCards-Update-1.5.1.exe**。首次安装或提示缺少匹配组件时，请运行 **KindleCards-Setup-1.5.1.exe**。任选一个，无需解压。安装程序未做代码签名，校验值见同名 .sha256 文件。

本次修复更新了 XML 解析器及开发工具依赖，并在发布前增加依赖审计。已安装 1.5.0 的用户也可直接运行轻量升级包。

### 升级前

请先在旧版导出完整 ZIP 备份并保留旧目录。首次打开时可从当前浏览器复制旧摘录。若书架为空或需迁移图片，请通过“备份与恢复”导入 ZIP。同编号资料优先保留本机版本。

### 主要更新

- 摘录与设置改用本机 SQLite，桌面快捷方式打开最新可用的已安装版本。
- 自动折叠 Kindle 连续输入草稿，支持切换原始记录核对。关联基于位置和时间推断，原始数据保留。
- 支持中文位置编号，修复跨页误去重、同页独立笔记覆盖和正文截断。
- 导出备份时复核内容，恢复前预览、保存快照，保护多窗口编辑。
- 优化书架和摘录排版，新增九款本机字体选项。没有安装对应字体时使用替代字体。
- 优化截图读取，批量卡片分包导出并记录失败项。

Windows x64. Use **Setup** for a fresh installation or **Update** for an existing compatible runtime. Export a full backup before upgrading. Both installers work offline and are unsigned.
