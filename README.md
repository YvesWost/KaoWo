# KaoWo（考我）

> 本地题库考场：AI 通过 MCP 工具开考、等交卷、取判分，你在浏览器里像学习通一样做题。  
> 服务端零模型调用，只做抽题、判分、存档、导出。无账号、无监控、完全离线。

- **入口**：`server.py`（MCP stdio + 本地 HTTP，同一个进程）
- **工作区配置**：`E:/Claw/Learn/.mcp.json`，服务名 `exam`，工具前缀 `mcp__exam__`
- **数据**：题库 `banks/`，作答快照 `data/sessions/`，导出 `data/result_*.xlsx`，用户配色 `data/theme-user.json`

> 项目名已定为 **KaoWo（考我）**；本地目录仍叫 `exam-mcp`、MCP 服务名仍是 `exam`，以保持现有配置与流程完全不变。

## 一次完整流程

```python
list_banks()                        # 看有哪些题库
import_bank("banks/生理期中.xlsx")   # 导入（也可先手动放进 banks/）
start_exam("生理期中")               # 开考，默认不限时，浏览器自动打开
  → 把返回的 url 给用户，用户在网页作答、交卷
wait_for_submit(session_id, 900)    # 阻塞等交卷（可跳过，直接等用户说交了）
get_result(session_id)              # 取逐题明细：错题、不会做、存疑选项、解析
export_result(session_id)           # 导出 xlsx
```

`start_exam` 参数：`minutes=0` 不限时（默认）；`>0` 到点自动交卷。`limit` 抽题数量，`order="random"` 打乱。

## 独立常驻服务（serve.py）

MCP 服务的寿命跟着 AI 客户端走，客户端一关就没人监听。`serve.py` 用同一套代码提供纯 HTTP 守护进程，不依赖 MCP，
也不继承 harness 的进程组，客户端关了照常收作答、落盘、到点交卷。

```bash
.venv/Scripts/python.exe serve.py --start    # 后台启动，默认 1230，被占退化随机端口
.venv/Scripts/python.exe serve.py --status   # pid / 实际端口 / 健康检查
.venv/Scripts/python.exe serve.py --stop     # 停止
.venv/Scripts/python.exe serve.py --run      # 前台调试，Ctrl+C 退出
```

也可以双击 `serve-start.bat` / `serve-stop.bat`（纯 ASCII，不会乱码）。

启动后题库完全由网址决定，不需要 MCP 开考：

```
http://127.0.0.1:1230/                                 首页：全部题库 + 每个题库的考场（可展开），开考表单
http://127.0.0.1:1230/exam                             考场列表：全部会话，筛选 / 搜索 / 按题库分组
http://127.0.0.1:1230/take?bank=生理学-第09章_选择题全量   直接开考，302 跳到 /exam/<sid>
http://127.0.0.1:1230/take?bank=生理学-第09章_选择题全量&minutes=45&limit=50&order=random
http://127.0.0.1:1230/take?bank=...&fresh=1            强制新开一场
```

| 参数 | 说明 |
|---|---|
| `bank` | 题库 id 或文件名，首页和 `/api/banks` 能查全量清单 |
| `minutes` | 限时分钟，0 或不写即不限时 |
| `limit` | 抽题数量，0 即全部 |
| `order` | `original` 原顺序 / `random` 打乱 |
| `fresh` | `1` 强制新开；不写则同一题库续上还没交卷的那一场 |
| `format` | `json` 返回 `session_id` 与 `url`，方便脚本批量开考 |

行为要点：

- 作答走原来的 `/api/session/<sid>/save`，页面防抖 700ms 推送，切 App / 锁屏 / 关页时用 `sendBeacon` 立即补一笔，服务端原子写 `data/sessions/<sid>.json`，进程重启不丢。
- **服务端按题合并，不整体覆盖**：每次 save 先读磁盘（吸收另一进程 / 另一台设备保存的作答），再与本次提交逐题合并，有内容的题才算数。电脑答一半换手机，手机那份旧快照推上来不会抹掉电脑新答的题。
- **换设备同步**：页面每 15 秒拉一次 `/api/session/<sid>`，把其他设备答过、本页还空着的题补进来；`save` 的回包也带合并后的全量 answers。
- 多进程共享 `data/sessions/`：每个进程按文件 `(mtime, size)` 签名判断内存副本是否过期，对方写盘后下一次读取自动重载。临时文件名带 pid + 随机后缀，不会互相踩。
- **单实例**：`--start` / `--run` 发现端口上已是 KaoWo 自己（`/api/health` 返回 `{ok:true,sessions:N}`）就拒绝再起第二个；状态文件丢了也能识别。
- HTML 实际端口写在 `data/serve.json`（`pid` / `port` / `lan` / `started_at`），被其他程序占用时会退化，按这里的端口访问；日志在 `data/serve.log`。
- 守护线程每 10 秒检查一次限时会话，到点自动交卷，不需要浏览器开着。
- 只预载和自动交卷 `origin=serve` 的会话；历史会话按需加载，避免常驻内存随会话数膨胀。
- 首页与考场列表是静态页（`static/home.html` / `static/sessions.html`，共享 `hub.js` / `hub.css`），数据来自
  `/api/banks` 与 `/api/sessions`；后者按文件 mtime 现读现扔，默认 50 条、上限 500，每条带
  `usable`（试卷快照还在不在）、`question_count`、`answered`、`score` / `auto_total`，前端不必逐场探测。
- 两页复用答题页的主题（`theme.js` + `style.css` 变量）与窄屏判别（同一组媒体查询加 `.compact`，行变卡片）。
- 会话能否打开取决于 `banks/_session_<sid>.json` 快照还在不在，快照被删的旧会话在列表里标「快照已删」，点不进去。
- 改了 `serve.py` 要 `--stop` 再 `--start`，否则跑的还是旧代码。
- MCP 实例（`server.py`）和 `serve.py` 可以同时存在，但同一时间只在一个端口上作答；两边共写 `data/`，靠上面的按题合并 + 文件签名保证不互相覆盖。

## 题库表格格式

第一行表头，列顺序随意，按名字匹配。**题干**和**标准答案**必需。

| 列 | 写法 |
|---|---|
| 题干 | `题干` / `题目` / `问题` |
| 选项 | `A`…`H`，或 `选项A`…`选项H`；也可只给一列 `选项`，写成 `A. 甲 ｜ B. 乙` |
| 标准答案 | `标准答案` / `正确答案` / `答案` |
| 可选列 | `解析`、`题型`、`分值` |

题型写 `单选题 / 多选题 / 判断题 / 填空题 / 简答题`；不写则按"有无选项 + 答案字母个数"推断。

答案写法：

- 单选 `B`；多选 `ABD`、`A、B、D`、`A,B,D` 都行
- 判断 `对/错`、`正确/错误`、`√/×`、`T/F`
- 填空一个空，多个可接受答案用 `|` 分隔：`白蛋白|清蛋白`
- 简答写参考答案，交卷后标为"待批改"，不自动判分
- 分值列留空时：单选/判断 1 分，多选/填空 2 分，简答 5 分

导入支持 `.xlsx` `.xlsm` `.csv` `.tsv` `.json`。CSV 编码自动试 UTF-8 / GB18030。

## LaTeX 公式

题干、选项、解析里可以写 LaTeX，用 `$...$`（行内）或 `$$...$$`（独立成行）包起来，也认 `\(...\)`、`\[...\]`。  
渲染用本地 KaTeX（`static/katex/`，含 20 个 woff2 字体），**完全离线**，不访问任何 CDN / API，亮暗主题都跟随文字色。

| 想显示 | 题库里写 |
|---|---|
| 米氏方程 | `$v=\frac{V_{max}[S]}{K_{m}+[S]}$` |
| 下标 / 上标 | `$K_m$`、`$[S]^2$` |
| 希腊字母 | `$\alpha$`、`$\Delta G$` |

- 判分比对的是原始字符串，公式不参与判分（答案仍是 `C` 这类字母），`$...$` 不影响对错。
- 公式语法坏了或没写 `$`，页面**保留原文不报错**（`throwOnError: false`），不会让整题崩；给某段文字加 `class="no-math"` 可跳过渲染。
- 静态资源走 `/static/<任意子路径>` 路由（带路径穿越防护），新增文件直接丢进 `static/` 即可。
- ⚠️ **从 PDF / OCR / Word 转题库时最容易踩的坑**：`\frac` 的反斜杠、`{}` 分组、`$` 定界符被剥掉，变成 `v=fracVmax[S]Km+[S]` 这种既不是合法 LaTeX、也读不通的乱码，任何渲染器都救不回来。导入前确认公式是 `$...$` 包住且 `\`、`{}` 都在。要订正就改**源 xlsx** 再重新 `import_bank`，不要手改 `banks/*.json`（会被覆盖）。

## 页面交互

- 每个选项右侧有一个虚线 `?`，点一下把它标成"没掌握"。标记与是否选中完全独立：可以选了标、也可以没选就标，一行可以标多个。标记只改变问号本身（变橙色实心），不改选项底色。
- 底部右侧 `不会做`：本题按 0 分计，自动跳到下一题。**不清空已选选项和已写文字**，最后一题不跳转，再点一次可取消。
- 右侧答题卡：蓝=已答，橙=不会做，右上角橙点=有存疑选项，蓝框=当前题，点格子跳转。左上角「答题卡」按钮全屏展开整张卷子的题干与选项（只显示自己的作答，不显示答案 / 解析），点任意题卡回到该题，「返回作答」或 `Esc` 关闭。
- 键盘：选择题 `A`–`H` / `1`–`8` 直选（`A`–`E` 即 `1`–`5`）；`Enter` / 空格 / `→` / `↓` 下一题，`←` / `↑` 上一题，`U` 不会做；`Alt+S` 弹出跳题对话框（输入题号，回车确认，Esc 取消）。填空 / 简答输入框内不拦截按键。
- 交卷：弹窗显示已答/未答/存疑数，确认后进结果页。结果页有得分环、按"错题 / 有存疑 / 不会做 / 待批改"筛选，顶部单独列出所有存疑选项。
- 不限时模式页头显示"不限时"；限时才显示倒计时，最后 5 分钟变红。

答案实时保存（防抖 700ms，不会做立即保存，切后台 / 关页时 `sendBeacon` 兜底），服务端 + localStorage 双备份，刷新可继续；换设备时服务端按题合并，另一台设备的作答 15 秒内自动同步到本页。

## 会话 id 与旧数据

- 新会话 id 为 12 位 hex（48 bit），并用 `O_EXCL` 原子占位快照文件 `banks/_session_<sid>.json`，多进程同时开考也不会撞号；旧版 8 位 id 的会话照样能打开，不需要改名。
- 会话文件字段：`id` / `bank`（快照 id）/ `bank_src`（来源题库 id）/ `title` / `question_count` / `order` / `started` / `deadline` / `minutes` / `status` / `answers` / `current` / `result` / `submitted_at` / `port` / `origin`（`serve` 或 `mcp`）。
- 2026-11-29 之前的旧会话缺 `bank_src` / `origin` / `question_count` / `order`，已按快照题干集合反查源题库补齐；迁移前原文件备份在 `data/backups/migrate-*/`。

## 主题配色

顶栏（手机端在题号抽屉顶部）点「配色」打开调色盘。**高度自定义**：轮廓、背景、字体三处可分别指定不同颜色，
主题色还会按「染色强度」大量铺到背景上，不只是改选中框那点轮廓。

**配置分两份，都不在题库里、不碰 `data/sessions/` 作答数据**：

| 文件 | 作用 | 进 git |
|---|---|---|
| `static/theme.json` | 出厂默认：预设色板 / 最小对比度 `contrast` / 默认染色强度 `strength` | 是（共享模板，可手改） |
| `data/theme-user.json` | 你实际选的配色（`base` / `accent` / `bg` / `text` / `strength`）+ 版本号 `rev` | 否（`data/` 已被 `.gitignore` 排除） |

**跨浏览器 / 端口 / 访问地址同步**：用户配色由服务端经 `/api/theme`（GET 读 / POST 写）持久化到
`data/theme-user.json`。页面用的是相对路径 `/api/theme`，所以无论从 `127.0.0.1`、`localhost` 还是
局域网 IP 访问，无论哪个端口、换哪个浏览器，读写的都是**同一份文件**：

- 启动即 GET 服务端配置并覆盖本地显示；
- 每次改动防抖（350ms）POST 推送，服务端做字段校验与原子写；
- 定时（3s）与切回页面时轮询，按 `rev` 跟随其他浏览器 / 标签页的改动（本地有未推送改动时本地优先）；
- `localStorage` 只留 `exam-ui:palette` / `exam-ui:theme` 两个键（与作答缓存 `exam:<sid>` 隔离），
  降级为「首帧防闪 + 服务端不可用时的离线缓存」，**不再是权威源**。

调色盘分三块，每块都有取色器 + hex 输入 + 「应用」+ `↺` 清除：

- **主题色 · 轮廓 / 选中框 / 按钮**：12 个预设色 + 自定义取色。决定 `--blue` 主色系（选中框、按钮、
  得分环、当前题描边）与边框线 `--line*`。保持色相 / 饱和度，只沿明度方向调整，直到主色与卡片背景达到
  `theme.json` 的 `contrast`（默认 4.5:1，WCAG AA 正文）；浅色压暗、暗色提亮，再由主色派生
  `--blue-dark` / `--blue-soft` / `--blue-grad` / `--blue-hover` / `--blue-cell-border`、聚焦光环、
  答题卡图例等整套色阶。
- **背景 · 主题色大量应用**：`染色强度` 滑块（0–100%，默认取 `theme.json` 的 `strength`=0.38）控制主题色
  铺到 `--bg` / `--surface` / `--surface-2/3` / `--hover-bg` 和边框的比例，越大背景越「有色」；
  也可「单独指定」一个背景色直接覆盖。**强度拉到 0** 即让背景与边框回到中性。
- **字体色**：可单独指定 `--ink*`；不指定时，若新背景让默认文字对比不足，会按最小对比度自动取纯黑或纯白。
  面板实时显示「字体 vs 卡片」对比度是否达标，并有「按最小对比度自动修正字体」一键修正。

规则与边界：

- **功能色不变**：红 / 黄 / 绿对错色、`--on-color` / `--on-amber` 始终不动。
- **默认零改动**：没自定义任何颜色时不写内联变量，页面与原来的明暗主题像素级一致。
- **复原**：只想褪掉背景染色 → 强度拉到 0；要连轮廓、字体一起复原 → 点「清除自定义」（`clearAll()`）。
  面板底部「☀ 浅色 / ☾ 深色」是原明暗切换，点任一个即切基底并清除全部自定义、回到该主题干净预设；
  用处不大所以缩成小按钮，紧挨「清除自定义」「完成」并排。
- **明暗统一由 `theme.js` 管理**：`app.js` 只剩「配色」按钮，独立的明暗按钮与 `toggleTheme` 已移除；
  `data-theme` 由本模块设置并监听，离线也能用。
- **配置文件**：两份都不进题库、不碰 `data/sessions/`。`static/theme.json`（进 git，出厂默认）含
  `defaultAccent` / `contrast` / `strength` / `presets`，可手改后刷新生效，读取失败时用 `theme.js`
  内置兜底；`data/theme-user.json`（不进 git）由 `/api/theme` 自动维护，删掉即回到出厂默认。
  静态资源走 `/static/` 路由，新增文件直接丢进 `static/` 即可，无需改后端。

主题色逻辑全在 `static/theme.js`（对外 `window.KaoWoTheme`，另含 `syncNow()` / `getState()`），
服务端读写在 `server.py` 的 `/api/theme` 与 `_theme_read` / `_theme_write`。作答、判分、保存、题库读取逻辑均未改动。

## 判分规则

| 题型 | 规则 |
|---|---|
| 单选 / 判断 | 选中集合与答案完全一致 |
| 多选 | 必须完全一致，没有部分分 |
| 填空 | 去空白、去中英文标点、忽略大小写后，命中任一备选答案 |
| 简答 | 不判分，`needs_review=true`，留给 AI 批改 |
| 不会做 | 一律 0 分，并在结果里单独标记（哪怕写了答案） |

## 导出表格

`序号｜题干｜选项｜标准答案｜用户答案｜选项存疑｜不会做｜是否正确｜得分｜用时(秒)｜解析`  
另有「汇总」sheet：得分、答对/答错/不会做、存疑选项清单。`only_wrong=True` 只导错题、存疑、不会做的题。

导出的表可以改完再导入（`选项` 列能被反向解析），做错题重练。

## 目录结构

```
exam-mcp/                ← 本地目录名；开源仓库名 KaoWo
├─ server.py            MCP 工具 + HTTP 服务 + 判分 + Excel 读写
├─ serve.py             独立常驻 HTTP 守护进程（不依赖 MCP，可后台运行，单实例）
├─ serve-start.bat      双击后台启动（纯 ASCII）
├─ serve-stop.bat       双击停止并打印状态
├─ static/exam.html     页面外壳（引入 KaTeX 与 theme.js）
├─ static/style.css     样式（明暗 + 主题色变量）
├─ static/app.js        答题逻辑（改交互从这里下手）
├─ static/home.html     题库总览首页（/）
├─ static/sessions.html 考场列表（/exam）
├─ static/hub.js        两页共享渲染 / 筛选 / 分组逻辑
├─ static/hub.css       两页共享布局（桌面网格 / 窄屏卡片）
├─ static/theme.json    出厂默认配色：预设色板 / 最小对比度 / 染色强度（进 git，可手改）
├─ static/theme.js      主题色计算 + 调色盘 + 服务端同步（独立模块，不碰作答逻辑）
├─ static/katex/        本地 KaTeX：css / js / auto-render / fonts（离线，勿删）
├─ banks/*.xlsx|json    题库；导入生成同名 .json
├─ banks/_session_*.json 开考时抽题快照（可随时删，勿当题库）
├─ data/sessions/*.json 每场作答与结果
├─ data/result_*.xlsx   导出的成绩表
├─ data/serve.json      常驻服务的 pid / 实际端口 / 局域网地址（自动维护）
├─ data/serve.log       常驻服务日志
└─ data/theme-user.json 用户配色（服务端持久化，跨浏览器/端口共享，不进 git）
```

## 环境与排障

依赖只有 `mcp>=2.3` 和 `openpyxl`，已装在 `.venv`：

```bash
cd E:/Claw/Learn/exam-mcp
.venv/Scripts/python.exe -m pip install -r requirements.txt
```

- **`/mcp` 显示 Failed to reconnect**：确认 `.mcp.json` 里 `command` 指向的 `.venv/Scripts/python.exe` 存在、`args` 指向的 `server.py` 存在；手动跑 `.venv/Scripts/python.exe server.py` 应该什么都不输出并挂住（stdio 服务，正常）。
- **改了代码不生效**：MCP 服务是会话启动时拉起的常驻进程，改完要重启会话（或 `/mcp` 重连）。
- **页面打不开**：服务随会话存活，会话结束端口就没了；`data/sessions/` 里的记录还在，下次开新会话时仍用固定端口，可继续访问旧会话。
- **端口固定为 1230**：`ensure_http` 默认绑 1230（绑定前用 `connect_ex` 探测，已被占用则退回随机端口）。因为 Windows 下 `ThreadingHTTPServer` 默认 `allow_reuse_address=True`，端口被占仍能 bind 成功，单靠 `except OSError` 兜底无效，故加了显式探测。`serve.py` 额外做了单实例判断：端口上若是 KaoWo 自己就拒绝启动第二个，提示先 `--stop`。若 1230 被其他程序占而退化，旧标签页仍指向 1230，需按新返回的 url 访问。要改默认端口就改 `server.py` 的 `ensure_http(port=1230)` 与 `serve.py` 的 `DEFAULT_PORT`。
- **换设备后答案少了**：现在服务端按题合并，不会整体覆盖。如果仍遇到，先看 `data/serve.json` 的端口是不是变了（手机旧标签页连到了一个已经不存在的端口，保存会失败并 toast「保存失败，答案已存在本地」），用首页的「进入」重新打开即可。
- **换浏览器 / 换端口配色没跟上**：配色存在服务端，页面加载即拉取、每 3 秒轮询；切到别的窗口再切回会立即同步。手动删掉 `data/theme-user.json` 后所有端回到出厂默认。
- **手机打不开（同一热点/局域网）**：服务绑 `0.0.0.0`，用你自己的局域网 IP 拼 `http://<你的IP>:1230/exam/<id>` 即可（`start_exam` 不再返回 `lan_urls`，需自行提供 IP）。仍不通再查 Windows 防火墙是否放行该 python.exe 的入站。
- **不要往 stdout 打印**：stdio 协议走 stdout，任何 `print` 都会破坏握手；调试写文件或 stderr。

## 已知限制

- 题干不支持插图（加图片题需要：导入时把图片复制到 `banks/media/`，页面用 `<img>` 渲染，约 30 行）
- 多选无部分分；简答不自动判分
- 单人单机使用，没有账号、防作弊、监控，也不打算加
- 每次开考会在 `banks/` 留一个 `_session_*.json` 快照，定期清理即可（只删已交卷会话的，正在答的删了试卷就打不开）
- 没有鉴权：同一局域网内任何人拿到 `<sid>` 就能看题、改作答。`/api/sessions` 会列出全部 sid。自用可以，别在公共网络暴露端口

## 改代码的入口

| 想改什么 | 改哪里 |
|---|---|
| 明暗配色、间距 | `static/style.css` 顶部 CSS 变量 |
| 主题色板 / 最小对比度 / 默认染色强度 | `static/theme.json`；三槽计算、调色盘、明暗切换与跨端同步都在 `static/theme.js` |
| 用户配色存哪 / 读写接口 | `server.py` 的 `THEME_FILE`（默认 `data/theme-user.json`）与 `/api/theme`（GET/POST） |
| 按钮、键盘、跳题逻辑 | `static/app.js` 的 `renderQuestion` / `onPanelClick` / `toggleUnknown` |
| 判分规则、部分分 | `server.py` 的 `grade_item` |
| 新增题型 | `server.py` 的 `TYPE_LABEL`、`grade_item`、`_guess_type`；`app.js` 的 `renderQuestion` |
| 导出列 | `server.py` 的 `EXPORT_HEAD` 与 `export_xlsx` |
| 端口、绑定地址 | `server.py` 的 `ensure_http`（默认端口 1230，被占退化随机）与 `BIND_HOST`（默认 `0.0.0.0`，允许手机等局域网设备访问；设环境变量 `EXAM_BIND=127.0.0.1` 可恢复仅本机） |
| 会话 id 分配 / 旧会话读取 | `server.py` 的 `_new_sid`（48 bit + `O_EXCL` 占位）与 `_get_session`（按文件签名重载）；`serve.py` 的 `_bind`（单实例） |
| 换设备作答合并规则 | `server.py` 的 `_merge_answers`（服务端权威）与 `static/app.js` 的 `mergeRemote` / `startCrossDeviceSync` / `saveOnLeave`（前端同步与兜底） |
| 公式定界符 / 渲染行为 | `static/app.js` 的 `MATH_DELIMS`、`renderMath` |
| 首页 / 考场列表页面 | `static/home.html`、`static/sessions.html`；渲染与筛选在 `static/hub.js`，布局在 `static/hub.css`；路由在 `serve.py` 的 `ServeHandler._route_get` |
| 会话列表 API 字段 | `serve.py` 的 `_session_item`（`usable` / `question_count` / `answered` / `score`）与 `_recent_sessions` |
| 静态资源 MIME / 放行目录 | `server.py` 的 `STATIC_TYPES`、`_route_get` 的 `/static/` 分支 |

## 许可证

本项目仅供个人学习使用，请遵守相关法律法规。