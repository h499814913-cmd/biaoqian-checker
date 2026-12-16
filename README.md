# 标前自查官（条款自查引擎）· 面向一人公司（OPC）

给一份招标文件，30 秒生成废标风险自查表，每条都带原文出处。
面向一人公司（OPC）与小微团队：没有专职标书员的中小企业老板 / 文员。隐私优先——上传可选「AI 精析」（发送前本地脱敏＋预览确认）或「本地初筛」（完全在浏览器内、不联网、断网可用）。内置两个预置项目，并支持**上传 / 粘贴自己的招标文件 → 抽取条款 → 生成自查表**。

> 以上为辅助筛查，不替代专业标书人员；判定请以招标文件原文为准。

## 在线使用

打开部署后的 URL 即可使用，无需安装、无需登录。预置项目为纯静态浏览；「上传招标文件 → AI 抽取」需要一个抽取接口：EdgeOne Edge Function（`/api/extract`，短时预览）或腾讯云 SCF 函数 URL（长期公网），见下文「AI 抽取后端」与「怎么部署」。

## 功能

- **上传招标文件 / AI 抽取**：顶部「上传招标文件」入口，支持 `.txt / .md / .docx / .pdf`，解析在浏览器本地完成（docx 用 JSZip、pdf 用 pdf.js，两库已本地打包进 `vendor/`，不走外网 CDN）；解析失败或不支持的格式可直接粘贴文本。四步可见进度：读取文件 → 抽取候选条款 → AI 分析中 → 生成自查表。成功后新增「我的文件 · <文件名>」项目 tab，复用全部卡片 / 统计 / 筛选 / 搜索 / 勾选 / 导出组件。**隐私提示：文本会发送到 AI 网关用于抽取，请勿上传含个人敏感信息的文件。**
- **隐私优先**：上传弹窗可选「AI 精析」（默认）或「本地初筛」。本地初筛复用客户端规则在浏览器内生成「我的文件 · 本地初筛」tab，不发任何网络请求、断网可用。AI 精析发送前自动本地脱敏（公司名/统一社会信用代码/电话/邮箱/银行账号/特定标签后人名→占位符，金额不脱敏，filename 脱敏），显示「即将发送的脱敏文本」预览，需点「确认发送」才发请求，AI 返回后本地还原原文。footer「清除本机数据」二次确认后清空勾选/上传项目/脱敏映射（本机数据只存在你的浏览器里）。
- **投标体检（模拟评标）**：统计卡下方「这次标，你能不能投？」入口，填 6 项企业条件（资质等级/项目经理安全员证书/近三年业绩/拟报价/已备材料/其他补充，不收集公司名·信用代码·手机号），按形式/资格/响应性三关逐条初判，给出会在哪一关被刷、最少补正建议（标注「建议，不保证」）。支持「改完再测」与「假如」反事实（补齐材料/降价/换证书/联合体）对比改善；示例企业固定项目一。体检走同一 SCF 函数 URL 的 `action=assess`，AI 初判仅供参考，不承诺中标或废标。**稳定性**：按企业条件优先选取最高风险/最相关 ≤10 条条款体检（覆盖资质/人员证书/业绩/报价限价/承诺函保证金/有效期工期/联合体/执照信用社保财务，其余红→黄→绿补齐），warnings 注明「本次仅体检最高风险/最相关 10 条条款，其余需人工核对」；输出收紧（items≤8、fix_plan≤3、短文案）；模型输出截断（finish_reason=length）或非 JSON 时自动把条款减半（10→5）并附更严格要求重试一次，仍失败返回结构化 `model_output_not_json` 友好提示；网关 402/429 提示「AI 额度/频率暂时不足，请稍后再试」。前端发送前也按同一策略预裁剪 ≤10 条，减小请求体。
- **项目切换**：项目一（洛龙区吕望小区安居项目(一期)供水工程 EPC，98 条）/ 项目二（汝阳县 S240 线大虎岭隧道至洛峪段改建工程，86 条），顶部展示招标人、最高限价、工期、投标有效期等项目信息；上传生成的项目动态追加，预置项目数据不变。
- **统计卡片**：总条数 / 红线 / 黄线 / 绿线 / 需人工确认，点击卡片可直接筛选。
- **筛选 + 搜索**：全部 | 红线 | 黄线 | 绿线 | 需人工确认；搜索框匹配条款要求、编号、需备材料。
- **条款卡片**：勾选框、编号、风险徽章、「实质性」徽章、条款要求、需备材料、章节出处、原文引用（折叠）、判定依据（折叠）、需人工确认标记。
- **勾选进度**：保存在浏览器 localStorage，顶部显示「已完成 x / y」，刷新不丢，可一键清空（按项目分别保存）。
- **必须立刻处理的三件事**：每个项目最要紧的三条红线事项。
- **导出**：打印（自动隐藏按钮、黑白友好、自动展开引用）、导出 JSON（含 `fileName`、`generatedAt`）、导出 CSV（带 BOM，Excel 直接打开）、复制 Markdown 清单。导出范围为当前筛选结果。
- **响应式**：手机可用；大屏（≥1600px）自动放大字号。
- **性能**：184 条分批懒渲染（IntersectionObserver，每批 30 条），首屏不卡。

### 关于「实质性」徽章

「实质性」是**合规判定标记**（依据招标文件中"实质性 / 否决 / 无效"等后果表述认定），**招标文件原文中并无 ★/▲ 符号**。原始自查表在编号后加的 ★ 即此判定标记，本应用改为文字徽章展示。

### 关于出处页

招标文件为 DOCX，无固定分页，条款级页码无法确认，出处页一律记 `null`，以章节／条款号定位。

## 本地运行

纯静态、零依赖、零构建。任选其一：

```bash
# 方式一：直接双击 index.html（data.js 为本地脚本，file:// 下可运行）
# 方式二：起一个静态服务器
python -m http.server 8080
# 或
npx serve .
```

浏览器打开 `http://localhost:8080`。

## 文件结构

```
biaoqian-checker/
├── index.html              # 页面骨架（含上传弹窗）
├── styles.css              # 样式（含响应式、打印、上传弹窗）
├── app.js                  # 全部交互逻辑 + 上传/解析/候选筛选/动态项目（原生 JS）
├── data.js                 # ★ 预置数据：184 条条款 + 项目信息 + 三件事 + 声明文案
├── build_data.py           # 数据生成脚本（从原始自查表 HTML 重新生成 data.js）
├── api-config.js           # AI 抽取接口地址配置（留空＝同源 /api/extract；可指向 SCF 函数 URL）
├── manifest.json           # PWA 清单（名称/图标/standalone/主题色）
├── sw.js                   # Service Worker（预缓存＋同源 cache-first；跨域 SCF 不缓存）
├── icons/                  # 本地 PNG 图标（192/512 ＋ maskable 版本）
├── functions/api/extract.js # EdgeOne Edge Function：POST /api/extract，AI 抽取 + 服务端双校验
├── scf/index.js            # 腾讯云 SCF Node.js 事件函数版（同一套逻辑，函数 URL 永久公网，带 CORS）
├── scf/package.json        # SCF 部署描述（无第三方依赖）
├── vendor/                 # 本地打包的解析库（不走 CDN）
│   ├── jszip.min.js        # docx 解压
│   ├── pdf.min.js          # pdf.js 主库
│   └── pdf.worker.min.js   # pdf.js worker
└── README.md
```

## AI 抽取后端

`functions/api/extract.js` 按 EdgeOne Makers Edge Functions 约定导出 `onRequestPost(context)`，运行于 V8 边缘运行时（非 Node.js）。流程：

1. 接收 `POST { text, filename? }`；校验 `text` 非空、长度 ≤ 60000 字符，超出返回 400。
2. **规则预筛**：按章节标题切分 + 关键词（资格/资质/保证金/否决/废标/实质性/★/▲ 等）筛候选句段，保留章节名、去重、风险词段优先；每批 ≤ 3500 字符（在 20000 上限内取小值，控制单次生成时长以避免网关超时）、最多 3 批，超出部分按风险优先截取并在 `warnings` 说明。
3. 调 OpenAI 兼容 `/chat/completions`（`temperature 0.1`、`max_tokens 2500`、每批限 12 条、要求只输出 JSON 数组）；瞬时 504/空响应退避重试一次，输出被截断时抢救其中完整的条款对象。
4. **服务端双校验（不信任模型）**：① `source_quote` 去空白后必须是原文子串，否则丢弃；② `risk_level` 服务端重算——引用/所在段落含「否决/无效/废标/取消资格/不予受理/不得参加」或 `is_starred` → red，明确「加分」→ green，否则 yellow。
5. 合并去重，返回 `{ ok, filename, clauseCount, clauses, warnings }`；失败返回结构化 `{ ok:false, error, detail }`（缺 key / 超时 / 模型错误 / 无有效条款），不崩溃。

**环境变量（只在服务端 `context.env` 读取，严禁写进前端、仓库、README 或任何文件）：**

| 变量名 | 用途 |
| --- | --- |
| `AI_GATEWAY_API_KEY` | AI 网关鉴权密钥 |
| `AI_GATEWAY_BASE_URL` | OpenAI 兼容网关基址 |
| `AI_GATEWAY_MODEL` | 抽取所用模型标识 |

这三个值在 EdgeOne Makers 控制台的环境变量中配置；代码与文档只引用变量名，不含任何取值。本地 `makers dev / deploy` 默认会把网关密钥同步进 `.env`，如需避免落盘可加 `--skip-ai-gateway-sync --skip-env-sync`（`.env` 已在 `.gitignore` 中）。

`scf/index.js` 是同一套逻辑的**腾讯云 SCF Node.js 18/20 事件函数版**（`exports.main_handler = async (event, context)`），从 `process.env` 读取同名变量，返回 `{ statusCode, headers, body }`；带 CORS（OPTIONS 返回 204；默认允许来源 `https://h499814913-cmd.github.io`，可用环境变量 `ALLOW_ORIGIN` 覆盖，支持逗号分隔多个来源，另放行 localhost 便于调试）；请求体 ≤ 约 100KB、空 body 返回 400、异常返回结构化错误 JSON。部署见「怎么部署 · 方案 B」。

## 怎么改条款数据

**只改 `data.js`**（或由脚本重新生成）。结构：

```js
window.BIAOQIAN_DATA = {
  app: { name, subtitle, tagline, disclaimer, substantiveNote, pageNote },
  projects: [
    {
      key: "A",                 // 项目标识（localStorage 勾选按 key 分开存）
      title: "项目一：…",        // 完整项目名
      meta: "招标人：…｜最高投标限价：…｜…",
      metaItems: ["招标人：…", "…"],   // 顶部信息 chips
      actions: ["三件事1", "三件事2", "三件事3"],
      clauses: [
        {
          id: "A-001",          // 编号
          risk: "red",          // red | yellow | green（不要改风险结论，除非复核原文）
          substantive: true,    // 实质性判定标记（非原文符号）
          requirement: "…",     // 条款要求
          materials: "…",       // 需备材料
          locator: "…",         // 章节／条款号定位
          quote: "…",           // 原文逐字引用（不得改写、不得编造）
          basis: "…",           // 判定依据（原文写明后果的句子）
          note: "…",            // 说明（可空）
          hr: true              // 是否需人工确认
        }
      ]
    }
  ]
};
```

新增项目：在 `projects` 数组追加一个对象（`key` 唯一），并在 `app.js` 顶部 `SHORT` 中补一个简称即可。

重新生成：把原始《招标文件条款自查表.html》放到仓库上级目录，运行 `python build_data.py`（仅用 Python 标准库）。

**数据红线**：不改条款原文、不新增条款、不改风险结论、不编造原文引用。当前 184 条来自已逐字校验的抽取结果（项目一 98：红 51 / 黄 39 / 绿 8；项目二 86：红 44 / 黄 37 / 绿 5）。

## 怎么部署

前端是纯静态、零构建，任何静态托管均可；抽取接口二选一。

### 方案 A：EdgeOne Makers（短时预览）

站点 + `functions/api/extract.js` 一起部署，`/api/extract` 同源可用，`api-config.js` 留空即可。

```bash
npm install -g edgeone@1.7.3   # 或 npx -y edgeone@1.7.3
export PAGES_SOURCE=skills
edgeone makers deploy --json --skip-ai-gateway-sync   # 已登录；避免把网关密钥写进本地 .env
# 或免登录发布（60 分钟内可认领）：
edgeone makers deploy --anonymous --json
```

AI 网关环境变量需先在控制台配置。**注意**：EdgeOne 默认域名的预览链接带 3 小时鉴权（eo_token cookie），不适合当长期提交链接；长期公网请用方案 B。

### 方案 B：GitHub Pages + 腾讯云 SCF 函数 URL（长期公网，推荐提交用）

1. **前端上 GitHub Pages**：仓库 Settings → Pages → Deploy from a branch → `main` / `(root)`，得到 `https://h499814913-cmd.github.io/biaoqian-checker/`。
2. **创建 SCF 函数**：腾讯云控制台 → 云函数 SCF → 新建「事件函数」，运行时 **Node.js 18.15（或 20）**，上传 `scf-extract.zip`（内含 `index.js` + `package.json`，无第三方依赖），执行方法 `index.main_handler`；内存 ≥ 256MB，**执行超时 ≥ 90 秒**（分批 + 重试实测 30–70s）。
3. **开启函数 URL 触发器**：鉴权类型选「免鉴权 / NONE」（公网可访问），请求方法允许 POST 与 OPTIONS（或 ANY），得到**永久公网函数 URL**。CORS 头由函数自身返回。
4. **配置环境变量**（函数配置 → 环境变量，值不入库）：`AI_GATEWAY_API_KEY`、`AI_GATEWAY_BASE_URL`、`AI_GATEWAY_MODEL`；可选 `ALLOW_ORIGIN`（默认 `https://h499814913-cmd.github.io`，可逗号分隔多个）。
5. **前端指向 SCF**：把 `api-config.js` 改为 `window.BIAOQIAN_API_URL = '<你的函数 URL>';`，commit + push，Pages 自动更新。
6. **验证**：`curl -i -X OPTIONS <函数URL>` 应返回 204 + `Access-Control-Allow-*` 头；`curl -X POST <函数URL> -H 'Content-Type: application/json' -d '{"text":"投标人须具备安全生产许可证，否则否决其投标。"}'` 应返回 `ok:true` 与条款。

两套后端逻辑一致（预筛/分批/双校验/结构化错误），切换只改 `api-config.js`，其余功能不变。

## PWA（可安装 / 离线）

- **安装**：Chrome/Edge 打开站点后点地址栏右侧「安装」图标（或菜单 → 安装应用）；页面 header 的「安装应用」按钮仅在浏览器触发 `beforeinstallprompt` 时显示。iOS Safari：分享 → 添加到主屏幕。
- **离线范围**：Service Worker（`sw.js`，缓存名 `biaoqian-v6`）预缓存全部静态资源（页面/样式/脚本/数据/manifest/vendor 解析库/图标）。断网时仍可打开页面、浏览预置 184 条条款、筛选/搜索/勾选/导出；**AI 抽取需联网**（跨域 SCF 请求不缓存、直接网络），离线时上传弹窗提示「当前离线，AI 抽取需要联网；预置条款仍可浏览」。
- **更新缓存**：静态资源变更后把 `sw.js` 顶部 `CACHE_NAME` 递增（如 `biaoqian-v7`）并 commit+push；新 SW 安装后 `skipWaiting`＋`clients.claim` 立即接管并清理旧缓存。
- **子路径**：所有资源路径相对（站点在 `/biaoqian-checker/` 子路径），SW 作用域自动适配；`file://` 下不注册 SW。

## 边界声明

以上为辅助筛查，不替代专业标书人员；判定请以招标文件原文为准。