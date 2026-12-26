# KaoWo（考我）

> 本地题库考场：AI 通过 MCP 工具开考、等交卷、取判分，你在浏览器里像学习通一样做题。  
> 服务端零模型调用，只做抽题、判分、存档、导出。无账号、无监控、完全离线。

- **入口**：`server.py`（MCP stdio + 本地 HTTP，同一个进程）
- **工作区配置**：`E:/Claw/Learn/.mcp.json`，服务名 `exam`，工具前缀 `mcp__exam__`
- **数据**：题库 `banks/`，作答快照 `data/sessions/`，背题进度与解析 `data/recite/`，导出 `data/result_*.xlsx`，用户配色 `data/theme-user.json`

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
http://127.0.0.1:1230/recite                           背题总览：已启动背题（有 data/recite/<题库>.json）的题库进度与待解析数量
http://127.0.0.1:1230/recite?bank=生理学-第09章_选择题全量   直接进入已启动背题的题库（未启动先到首页点「启动背题」）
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
- 底部 `不会做` 左侧有 `疑问` 按钮：默认收起，点一下在本题下方展开输入框，写对这道题的疑问；每题一条字符串，自动保存。已有内容时按钮带主题色小圆点，清空保存后消失。单题切题会收起，全览模式每张卡片独立展开。
- 右侧答题卡：蓝=已答，橙=不会做，右上角橙点=有存疑选项，蓝框=当前题，点格子跳转。有疑问的题在同一右上角显示主题色点，同时有存疑选项时主题色点优先；图例另标「有疑问」。左上角「答题卡」是普通文字样式，悬停高亮可点击：点一下把整张卷子连续铺开（题目全览），右侧仍是同一张题号卡片、同一套规则；所有题目都能直接点选项 / 勾存疑 / 写填空简答 / 标不会做，滚轮连续上下滚动时右侧当前题自动跟随，点右侧题号跳到对应题卡（不退出全览）；再点一次「答题卡」回到逐题模式并保持当前题。全览模式的「当前题」按屏幕中线判定：中线落在哪张题卡上（以每张卡片顶部起始线为界）就是哪一题，落在两张卡片的间隔里归上一张；切回逐题模式也定位到该题。点击上一题 / 下一题或 `Alt+S` 跳题后，若当前题号格不在右侧答题卡滚动框内，答题卡会平滑滚动把它带入视野（手机端对应可滚动的题号抽屉）。
- 键盘：选择题 `A`–`H` / `1`–`8` 直选（`A`–`E` 即 `1`–`5`）；`Enter` / 空格 / `→` / `↓` 下一题，`←` / `↑` 上一题，`U` 不会做；`Alt+S` 弹出跳题对话框（输入题号，回车确认，Esc 取消）。填空 / 简答输入框内不拦截按键。
- 交卷：弹窗显示已答/未答/存疑数，确认后进结果页。结果页有得分环、按"错题 / 有存疑 / 不会做 / 有疑问 / 待批改"筛选，顶部单独列出所有存疑选项，每题展示「我的疑问」。
- 不限时模式页头显示"不限时"；限时才显示倒计时，最后 5 分钟变红。

答案实时保存（防抖 700ms，不会做立即保存，切后台 / 关页时 `sendBeacon` 兜底），服务端 + localStorage 双备份，刷新可继续；换设备时服务端按题合并，另一台设备的作答 15 秒内自动同步到本页。

## 做题模式疑问

- 入口：题目底部「不会做」左侧的 `疑问` 按钮。默认收起，不占常驻空间；点击后在题目卡片内展开输入框，每题只存一条字符串，不设整卷 / 全局疑问。
- 保存：输入停顿 500ms 自动保存，失焦 / 切题 / 切后台 / 关页面立即补发；数据放在会话 JSON 的 `doubts` 字典里，形如 `{"q1": "疑问文本"}`，随 `answers` 一起按题合并并跨设备同步。
- 显示：已写内容的题，`疑问` 按钮右上角带主题色小圆点；右侧答题卡题号格右上角有疑问时显示主题色点，优先级高于「存疑选项」的琥珀色点（两者都有只显示主题色点），图例标有「有疑问」。
- 交卷后：结果页每题展示「我的疑问」并可按「有疑问」筛选；`get_result(detail=True)` 返回顶层 `doubts` 和每题 `doubt`，`get_result(detail=False)` / `wait_for_submit` 的摘要带出 `我的疑问：...`；导出表增加「我的疑问」列。
- 设计文档：`docs/疑问板设计.md`。

## 背题模式（/recite）

期末直接背题库用，独立于正式考试：**不创建考场、不写 `data/sessions/`、不生成 `_session_*` 快照**，原题库只读。

- 入口：首页（题库总览）题库行首次显示「启动背题」按钮，点击后才创建 `data/recite/<题库>.json` 并进入背题页；已启动的题库行显示「背题」直接进入。`/recite` 总览只列出已有进度 json 的题库（已看、不会做、存疑选项、待解析 / 已解析数量）；未启动的题库直接访问 `/recite?bank=<id>` 或调背题 API 会返回「该题库还没有启动背题」。
- 单题默认遮住答案，点「显示答案」（或空格）才显示标准答案；答案是否显示即该题「看过 / 未看」：显示记看过（`seen = 1`），遮住或未显示记未看（`seen = 0`）。跳到看过的题会直接显示答案。
- 当前进度指针随切题保存在进度 json（`current` 字段），刷新或重新打开背题页会定位回上次所在的题目。
- 交互与答题页一致：每个选项右侧 `?` 标记存疑选项（可多选，与是否翻开答案无关）；「不会做」切换整题标记；「收藏」只标出题目。三者每次都立即写入 `data/recite/<题库>.json`，刷新后保留。
- **疑问板**：「疑问」按钮在收藏星号和「不会做」之间（手机上「疑问」与「不会做」等宽平分星号右侧剩余宽度）。默认收起，点击在卡片底部展开输入框；每题一条字符串（上限 2000 字），输入停顿 500ms 自动保存，失焦 / 切题 / 切后台 / 关页立即保存（`sendBeacon` 兜底），localStorage 备份未确认文本防止断网或刷新丢失。已写疑问时按钮带主题色小圆点；右侧答题卡题号格右上角有疑问显示主题色点，优先级高于存疑选项的琥珀色点。
- 疑问与 AI 解析：写了非空疑问的题即使没有标「不会做 / 存疑选项」也会进入待解析队列（`待解析 / 已解析` 统计与筛选按此计算，`有标记` 仍只统计不会做 / 存疑选项）。`get_recite_marked` 返回每项的 `doubt` 字段，模型应先回答疑问再讲题；修改疑问会让已生成的 AI 解析变为「标记已更新，待重新解析」。「重置进度」会连同疑问一起清空。
- 筛选：全部 / 未看 / 不会做 / 存疑选项 / 有标记 / 待解析 / 已解析；支持原序 / 随机顺序。键盘：`空格`/`Enter` 翻答案，`←`/`→` 上下题，`U` 不会做。手机端在题目卡内左滑下一题、右滑上一题（水平位移超过 56px 且明显大于纵向位移才触发，不干扰上下滚动、长按选字与答题卡抽屉）。
- 题库自带 `explanation` 多数为空或不可用，背题页不依赖它；有内容时折叠显示为「题库原解析」仅供参考。
- **模型批量解析**：题库基本只有标准答案，解析由用户在对话里让助手统一生成：
  1. 用户在背题页标记不会做 / 存疑选项，或写下本题疑问；
  2. 助手调用 MCP 工具 `get_recite_marked(bank)`，一次取回所有需解析且待解析的题（题干、选项、标准答案、标记、用户疑问 `doubt`、题目指纹 `fp`、标记签名 `marks_sig`）；
  3. 模型批量生成解析后调用 `save_recite_explanations(bank, items)` 回写。服务端校验 `qid` / `fp` / `marks_sig`（以及可传的 `doubt`），不一致的条目跳过，避免解析对错题；
  4. 解析写入 `data/recite/explanations/<题库>.json`（记录绑定的 `doubt`），背题页点「刷新解析」或切回页面即可看到，标为「已解析」；新增存疑选项、修改疑问或题目内容变化后旧解析自动按待重新解析处理。
- 「重置进度」只清空已看与标记，保留模型解析；页面不再显示待解析提示横幅与「复制解析指令」。
- 进度与解析分文件、分进程写：HTTP 服务（`serve.py`）写进度，MCP 服务（`server.py`）写解析，避免互相覆盖。

## 会话 id 与旧数据

- 新会话 id 为 12 位 hex（48 bit），并用 `O_EXCL` 原子占位快照文件 `banks/_session_<sid>.json`，多进程同时开考也不会撞号；旧版 8 位 id 的会话照样能打开，不需要改名。
- 会话文件字段：`id` / `bank`（快照 id）/ `bank_src`（来源题库 id）/ `title` / `question_count` / `order` / `started` / `deadline` / `minutes` / `status` / `answers` / `doubts` / `current` / `result` / `submitted_at` / `port` / `origin`（`serve` 或 `mcp`）。
- 2026-11-29 之前的旧会话缺 `bank_src` / `origin` / `question_count` / `order`，已按快照题干集合反查源题库补齐；迁移前原文件备份在 `data/backups/migrate-*/`。

## 主题配色

顶栏（手机端在题号抽屉顶部）点「配色」打开调色盘。配色分两层：**基础规则**只由一个主题色 accent 派生整套色板；**逐项微调**保留单独的背景色、字体色与背景染色强度覆盖。

**基础规则（单主题色派生）**：浅色基底是纯白 `#FFFFFF`，深色基底是纯黑 `#000000`，反向基底就是另一个极端；混合采用逐通道线性插值 `base + (accent - base) × t`。

| 角色 | 比例 / 规则 | CSS 变量 |
|---|---|---|
| 页面 background | 基底混 8% accent | `--bg` |
| 卡片 surface | 基底混 16% accent | `--surface` |
| 内层 surfaceVariant | 基底混 20% accent | `--surface-2` |
| 第三层 surface3 | 基底混 24% accent | `--surface-3` |
| 行底色 rowBg | 暗色 card 混 4% 白 / 浅色 card 混 42% 白 | `--row-bg` |
| 悬浮 hover | card 混 accent（深 10% / 浅 7%） | `--hover-bg` |
| 弱描边 / 描边 / 分隔 | 暗色白-alpha（7.5% / 14% / 10%），浅色深色-alpha（10% / 18% / 12%） | `--line` / `--line-strong` / `--sep` |
| 选中填充 selectedFill | 主题色半透明叠在卡片上（深 18% / 浅 10%） | `--sel-fill` / `--lg-done-bg` |
| 选中框 selectedFrame | 主题色半透明描边（深 50% / 浅 40%） | `--sel-frame` / `--lg-done-bd` |
| 正文 onBackground | accent 混 80% 反向基底 | `--ink` |
| 次文字 / 弱文字 | onBackground 混 22% / 36% 基底 | `--ink-2` / `--ink-3` |
| 高亮色 accentStrong | 深色下主题色相对亮度 < 0.12 时向白混 30%，否则等于 accent | `--accent-strong` |
| 高亮底 / 高亮线 | 高亮色半透明（软底 18% / 10%，线 48% / 38%，深色 / 浅色） | `--accent-soft` / `--accent-line` / `--blue-soft` |
| 强调文字 accentText | 深色 accent 混 55% 白 / 浅色 accent 混 32% 黑 | `--accent-text` / `--blue-dark` |
| 次主色 / 主按钮 hover | 深色 accent 混 25% 白、hover 混 12% 白；浅色混 25% / 10% 黑 | `--blue-grad` / `--blue-hover` |
| 主色上的文字 | accent 相对亮度 > 0.18 用 `#12081F`，否则 `#FFFFFF` | `--on-primary` |
| 页面水洗 + 氛围光 | 顶 = background 混 3% 反向基底；底 = background 混黑（深 12% / 浅 6%）；叠两团主题色径向光晕 | `--wash-top` / `--wash-foot` / `--glow-1` / `--glow-2` |
| 卡片玻璃层 | 白-alpha 顶亮渐变 + 细边，圆角 18px | `--card-hi` / `--card-lo` |
| 顶栏玻璃 | 表面色半透明渐变 + 18px 背景模糊 + 细底边 | `--topbar-top` / `--topbar-bot` |
| 按钮 / 柔光 / 滚动条 | 半透明按钮底、主色柔光、主题色半透明滚动条滑块 | `--btn-bg` / `--btn-glow` / `--scroll-thumb` |

**网页表现层**：页面背景用两层主题色径向光晕叠竖向水洗；顶栏是半透明渐变 + `backdrop-filter: blur(18px)` 的玻璃条；卡片 / 题卡 / 答题卡面板统一叠白-alpha 高光渐变、1px 细边和 18px 圆角；选项与题号格用独立的行底色，不再和卡片表面糊成一片；选中态、悬停态、选中框和标签都改用主题色半透明叠加，强调文字用单独提亮的 `--accent-text`；标题 / 题号前有 3px 主题色短竖条；主按钮带主题色柔光。

**逐项调色**：主题色、背景、字体色三块都保留取色器 + hex 输入 + 「应用」+ `↺` 恢复规则派生；背景另有 `染色强度` 滑块（0–100%，100% 即上表规则原值，可调淡或调浓）。

- **主题色**：12 个预设色 + 自定义取色，`--blue` 直接等于所选 accent；选中 / 悬停 / 描边额外用 `--accent-strong`（深色下若 accent 太暗会先提亮一档，避免深绿之类暗色在暗底上选中框看不见）；`↺` 恢复默认主题色。
- **背景**：未单独指定时页面 / 卡片按上表比例 × 染色强度派生；单独指定背景后，页面用该颜色，卡片 / 内层 / 第三层向 accent 递进（12% / 18% / 24%），行底色、悬浮、选中填充 / 选中框、玻璃高光与页面水洗仍按当前底色重算，保证高亮清楚。
- **字体色**：未单独指定时按规则派生；若自定义背景让正文对比不足，自动改用黑或白保证可读。也可单独指定，次文字 / 弱文字由该色向卡片面混 28% / 44%；面板实时显示「文字 vs 卡片」对比度，并有「按最小对比度自动修正字体」一键修正。
- **读数**：面板实时列出页面 / 卡片 / 文字 / 主色 / 强调字 / 选中填充 / 选中框 / 水洗顶底与对比度（选中填充 / 选中框显示按当前卡片表面合成的实色值，便于和主题色对照）。

**配置分两份，都不在题库里、不碰 `data/sessions/` 作答数据**：

| 文件 | 作用 | 进 git |
|---|---|---|
| `static/theme.json` | 出厂默认：默认主题色 / 预设色板 / 最小对比度提示线 `contrast` | 是（共享模板，可手改） |
| `data/theme-user.json` | 你实际选的配色（`base` / `accent` / `bg` / `text` / `strength`，`null` 表示按规则派生）+ 版本号 `rev` | 否（`data/` 已被 `.gitignore` 排除） |

**跨浏览器 / 端口 / 访问地址同步**：用户配色由服务端经 `/api/theme`（GET 读 / POST 写）持久化到
`data/theme-user.json`。页面用的是相对路径 `/api/theme`，所以无论从 `127.0.0.1`、`localhost` 还是
局域网 IP 访问，无论哪个端口、换哪个浏览器，读写的都是**同一份文件**：

- 启动即 GET 服务端配置并覆盖本地显示；
- 每次改动防抖（350ms）POST 推送，服务端做字段校验与原子写；
- 定时（3s）与切回页面时轮询，按 `rev` 跟随其他浏览器 / 标签页的改动（本地有未推送改动时本地优先）；
- `localStorage` 只留 `exam-ui:palette` / `exam-ui:theme` 两个键（与作答缓存 `exam:<sid>` 隔离），
  降级为「首帧防闪 + 服务端不可用时的离线缓存」，**不再是权威源**。

规则与边界：

- **功能色不变**：红 / 黄 / 绿对错色、`--on-color` / `--on-amber` 始终不动。
- **默认也走规则**：未自定义任何颜色时，页面、卡片、文字、细边、选中填充 / 选中框、行底色、玻璃高光、氛围光、水洗渐变与答题卡图例全部由默认主题色按上表实时写入内联变量。
- **复原**：每块的 `↺` 只清除该槽位覆盖，立即回到规则派生；点「清除自定义」清空 accent / bg / text / strength，保留当前明暗基底回到默认规则。
- **明暗基底**：面板底部「☀ 浅色 / ☾ 深色」切基底时保留主题色，清掉背景 / 字体 / 强度覆盖，回到该基底的规则派生；`data-theme` 统一由 `theme.js` 设置并监听，离线也能用。
- **配置文件**：两份都不进题库、不碰 `data/sessions/`。`static/theme.json`（进 git，出厂默认）含
  `defaultAccent` / `contrast` / `presets`，可手改后刷新生效，读取失败时用 `theme.js`
  内置兜底；`data/theme-user.json`（不进 git）由 `/api/theme` 自动维护，删掉即回到出厂默认。
  静态资源走 `/static/` 路由，新增文件直接丢进 `static/` 即可，无需改后端。

主题色逻辑全在 `static/theme.js`（对外 `window.KaoWoTheme`，含 `refresh` / `openPalette` / `setBase` / `setAccent` / `setBg` / `setText` / `setStrength` / `autoFixText` / `clearAll` / `syncNow` / `getState`），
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

`序号｜题干｜选项｜标准答案｜用户答案｜选项存疑｜不会做｜是否正确｜得分｜用时(秒)｜我的疑问｜解析`  
另有「汇总」sheet：得分、答对/答错/不会做、存疑选项清单。`only_wrong=True` 只导错题、存疑、不会做的题。

导出的表可以改完再导入（`选项` 列能被反向解析），做错题重练。

## 目录结构

```
exam-mcp/                ← 本地目录名；开源仓库名 KaoWo
├─ server.py            MCP 工具 + HTTP 服务 + 判分 + Excel 读写
├─ recite.py            背题数据层：进度 / 标记 / 题目指纹 / AI 解析缓存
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
├─ static/recite.html   背题模式页面外壳（/recite）
├─ static/recite.js     背题交互：遮答案、标记、筛选、解析展示
├─ static/recite.css    背题页专用布局
├─ static/theme.json    出厂默认配色：默认主题色 / 预设色板 / 最小对比度提示线（进 git，可手改）
├─ static/theme.js      主题色计算 + 调色盘 + 服务端同步（独立模块，不碰作答逻辑）
├─ static/katex/        本地 KaTeX：css / js / auto-render / fonts（离线，勿删）
├─ banks/*.xlsx|json    题库；导入生成同名 .json
├─ banks/_session_*.json 开考时抽题快照（可随时删，勿当题库）
├─ data/sessions/*.json 每场作答与结果
├─ data/recite/*.json   背题进度与标记（HTTP 服务写）
├─ data/recite/explanations/*.json  模型回写的背题解析（MCP 服务写）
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
| 主题色板 / 最小对比度提示线 / 单主题色派生比例 | `static/theme.json` 与 `static/style.css` 顶部变量；单色派生、逐项微调（背景 / 字体 / 染色强度）、半透明高亮、玻璃层 / 氛围光 / 选中框规则、调色盘与跨端同步都在 `static/theme.js` |
| 用户配色存哪 / 读写接口 | `server.py` 的 `THEME_FILE`（默认 `data/theme-user.json`）与 `/api/theme`（GET/POST） |
| 按钮、键盘、跳题逻辑 | `static/app.js` 的 `renderQuestion` / `onPanelClick` / `toggleUnknown` |
| 判分规则、部分分 | `server.py` 的 `grade_item` |
| 新增题型 | `server.py` 的 `TYPE_LABEL`、`grade_item`、`_guess_type`；`app.js` 的 `renderQuestion` |
| 导出列 | `server.py` 的 `EXPORT_HEAD` 与 `export_xlsx` |
| 端口、绑定地址 | `server.py` 的 `ensure_http`（默认端口 1230，被占退化随机）与 `BIND_HOST`（默认 `0.0.0.0`，允许手机等局域网设备访问；设环境变量 `EXAM_BIND=127.0.0.1` 可恢复仅本机） |
| 会话 id 分配 / 旧会话读取 | `server.py` 的 `_new_sid`（48 bit + `O_EXCL` 占位）与 `_get_session`（按文件签名重载）；`serve.py` 的 `_bind`（单实例） |
| 换设备作答合并规则 | `server.py` 的 `_merge_answers`（服务端权威）与 `static/app.js` 的 `mergeRemote` / `startCrossDeviceSync` / `saveOnLeave`（前端同步与兜底） |
| 做题疑问 | `server.py` 的 `_merge_doubts`、`session_payload`、`/save`、`/submit`、`build_result`、`summary_text`、`export_xlsx`；`static/app.js` 的 `onDoubtInput` / `toggleDoubt` 与结果页 `doubt-show`；样式在 `static/style.css` 的 `.doubt-*` 与 `.cell.has-doubt::after` |
| 公式定界符 / 渲染行为 | `static/app.js` 的 `MATH_DELIMS`、`renderMath` |
| 首页 / 考场列表页面 | `static/home.html`、`static/sessions.html`；渲染与筛选在 `static/hub.js`，布局在 `static/hub.css`；路由在 `serve.py` 的 `ServeHandler._route_get` |
| 背题模式 | 页面与请求在 `serve.py` 的 `/recite`、`/api/recite/*`；数据与指纹在 `recite.py`；前端在 `static/recite.*`；模型解析 MCP 工具 `get_recite_marked` / `save_recite_explanations` 在 `server.py` 末尾 |
| 会话列表 API 字段 | `serve.py` 的 `_session_item`（`usable` / `question_count` / `answered` / `score`）与 `_recent_sessions` |
| 静态资源 MIME / 放行目录 | `server.py` 的 `STATIC_TYPES`、`_route_get` 的 `/static/` 分支 |

## 许可证

本项目仅供个人学习使用，请遵守相关法律法规。