# Magpie 代理中心

在 [Magpie](https://github.com/yetone/magpie) 内管理 mihomo 订阅、切换节点、配置供应商分流。支持 **Windows x64 桌面版** 和 **Linux Docker 容器里的 Magpie Web**。插件只监听 `127.0.0.1`，不修改系统代理，不开 TUN。

## 快速安装

在 Magpie 的「插件 → 发现」中填写以下地址并安装。

```text
github:llbb32236-ctrl/magpie-flclash
```

打开「代理中心 → 配置」添加 Clash / mihomo 订阅或粘贴 YAML，再到「概览」确认运行状态。首次启动需要下载 mihomo。启用「接管 Magpie 全局代理」后，Magpie 的代理设置会随核心状态切换。

仓库名为 `magpie-flclash`，插件内部包名为 `magpie-proxy-center`。本项目参考了 `mojinhai/magpie-flclash` 的使用方式，两者默认使用相同的本地服务端口，请避免同时启用。

## 代理中心 1.1

- **概览** 显示当前节点、策略路径、已测延迟、运行时长、上传下载曲线和 TCP / UDP 连接数。点击节点名称进入对应策略组，点击电源按钮启动或停止核心。核心信息卡右上角的「…」可查看插件版本、端口和数据目录。
- **配置** 支持 Clash / mihomo 订阅和本地 YAML。列表只显示订阅来源域名，原链接保存在本地用于更新。能识别的流量、重置日、到期日等提示单独展示。查看原文时请注意保护节点凭据。
- **节点** 每次只展开一个策略组，支持名称和协议搜索、按延迟或名称排序。手动组可以选择节点，自动组由核心决定出口。订阅提示项不参与列表展示和测速，原始配置及核心选路保持不变。
- **分流** 可以搜索供应商，并给供应商固定一个节点或策略组。插件将供应商的 `proxy` 指向回环地址上的专用混合端口（从 18100 开始），清除分流或停止核心后还原原值。
- **日志** 显示最近 300 行，支持关键词和日志级别筛选、暂停更新和跳到最新。
- **外观** 右上角可选跟随系统、浅色或深色，并提供珊瑚红、海湾蓝、松石绿、鸢尾紫四种主题色。外观保存在插件自己的状态文件中，同一实例的不同浏览器共享该设置。切换外观不会启停核心或修改代理。

### 如何读懂概览

规则模式下，顶部卡片沿 `MATCH` 或 `FINAL` 规则对应的策略组逐层查找节点。若没有兜底规则，优先展示主手动组。其他规则或独立分流可能使用不同节点，以「实时连接」中的实际出口为准。全局模式跟随 `GLOBAL`，直连模式显示直连。负载均衡和链式代理不会被标成单一固定节点。

速率由 mihomo 的累计流量差值计算，约每两秒采样一次，曲线和峰值展示最近 30 个样本。首次采样、核心停止或统计不可用时显示「—」。连接表只汇总当前活跃连接的出口、策略组、连接数和字节数，不显示访问域名或进程名。核心日志仍可能包含访问记录。

从旧版升级时，先更新插件并重新加载插件宿主，再刷新整个 Magpie 页面。保留原有的 `proxy-center` 数据目录即可沿用配置和选择。旧订阅可通过「更新订阅」刷新离线节点统计和套餐信息。

## 目录结构

```
magpie-flclash/
├─ package.json            Magpie 插件清单（magpie.page / magpie.options）
├─ index.mjs               插件宿主入口：启动本地服务、后台启动 mihomo
├─ lib/
│  ├─ service.mjs          127.0.0.1 上的页面与 API 服务（令牌 / CORS / Host 校验）
│  ├─ app.mjs              控制器：配置、核心生命周期、接管与还原
│  ├─ config.mjs           从订阅生成 mihomo 运行配置（剥离危险字段）
│  ├─ core.mjs             核心定位、SHA256 校验下载、启动/就绪/终止
│  ├─ api.mjs              mihomo 外部控制器客户端
│  ├─ magpie.mjs           对 Magpie settings.json / providers.json 的可还原修改
│  ├─ subscription.mjs     订阅下载与校验
│  ├─ state.mjs            状态持久化（原子写入）
│  └─ js-yaml.mjs          YAML 解析（MIT，nodeca/js-yaml）
├─ page/
│  ├─ index.html + boot.js 入口页：把 Magpie 沙箱 frame 带到本地服务
│  ├─ ui.html + app.js + style.css + icon.svg   真正的界面
├─ data/                   随包的 GeoSite.dat、geoip.metadb
├─ test/                   node:test 自动化测试
├─ LICENSE                 GPL-3.0
└─ THIRD-PARTY-NOTICES.md
```

## 在 Windows 桌面版 Magpie 中运行

Windows x64 可以直接运行插件和 mihomo，无需 Docker。在 PowerShell 中运行 `magpie plugin list`，如果本地目录已显示为 `on`，跳过安装。首次安装时，把路径换成包含 `package.json` 的插件目录。

```powershell
magpie plugin add 'D:\magpie-flclash'
```

1. 在 Magpie 打开「代理中心 → 配置」，粘贴完整订阅链接并点击「下载并添加」，或粘贴 YAML 后点击「保存为本地配置」。
2. 如果「启动插件时自动连接」已关闭，添加后到「概览」点击「启动」。首次启动会下载并校验 Windows 版核心。离线使用时可以提前放置已验证的 `bin\mihomo.exe`。
3. 看到「运行中」后，如需让 Magpie 的请求使用这个代理，再勾选「接管 Magpie 全局代理」。

更新本地插件页面文件后，重新加载整个插件页面，或完全退出并重新打开 Magpie。插件右上角的「刷新」只更新状态。Magpie 沙箱禁止原生表单提交，两个添加按钮都直接调用插件 API。

## 安装到 Docker 里的 Magpie

容器里的 Magpie 需要支持插件页与 `magpie.service`。

### 方式 A：从 GitHub 安装

```bash
docker exec -it <容器名> magpie plugin add github:llbb32236-ctrl/magpie-flclash

# 查看是否已装上 / 是否开启
docker exec -it <容器名> magpie plugin list
```

若你的 Magpie 版本对含二进制数据文件的仓库有确认提示，按提示确认即可（部分版本支持 `--yes`）。

### 方式 B：直接把目录拷进容器

```bash
docker cp ./magpie-flclash <容器名>:/config/magpie-plugins/magpie-flclash

# 容器里 Magpie 以非 root（uid 65532）运行，拷贝后修正属主
docker exec -u 0 <容器名> chown -R 65532:65532 /config/magpie-plugins/magpie-flclash

docker exec -it <容器名> magpie plugin add /config/magpie-plugins/magpie-flclash
```

> 放在 `/config` 下（容器的持久卷）是为了容器重建后插件仍在；`magpie plugin add <路径>` 记录的是这个路径本身，不会复制。

### 打开界面

- 在 `magpie web` 左侧栏点击 **「代理中心」**，也可以直接访问 `http://<服务器IP>:13430/?view=plugin-magpie-proxy-center`。请按实际情况替换地址和端口。
- 远程浏览器能打开页面，靠的是 Magpie 的 `magpie.service` 反向代理：插件声明了 `magpie.page.service {port: 3488, option: "port"}`，Magpie 在 `magpie web` 下把页面 frame 导航到 `/_magpie/plugin/<token>/_magpie/service/`，由 Magpie 转发到容器里的 `127.0.0.1:3488`。**不要把 3488 暴露到公网**，它只绑定回环地址。
- 第一次打开页面时 Magpie 会拉起插件宿主（Bun），插件随即在 `127.0.0.1:3488` 起服务，并在后台启动 mihomo（如果已有配置且开启自动连接）。

### 可选：插件选项

一般不需要改。确实需要时：

```bash
docker exec -it <容器名> magpie plugin options magpie-proxy-center '{"port":3488,"corePath":"/config/mihomo/mihomo"}'
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `port` | `3488` | 插件本地 HTTP 服务端口（页面/API）。**自定义 options 时务必保留这个键**，`magpie.service` 靠它找端口。 |
| `corePath` | 空 | 指定已有的 mihomo 可执行文件（容器内路径），跳过下载。 |
| `autoStart` | `true` | 宿主启动时自动连接（有当前配置就启动核心）。 |
| `takeOverMagpie` | `true` | 核心就绪后把 Magpie `settings.json` 的 `proxy` 指向本地混合端口。 |
| `mode` | `rule` | 初始/覆盖代理模式：`rule` / `global` / `direct`。 |
| `mixedPort` | `18090` | 首选混合端口（被占用时自动顺延）。 |
| `controllerPort` | `18091` | 首选 mihomo 外部控制器端口（被占用时顺延）。 |
| `delayTestUrl` | `https://www.gstatic.com/generate_204` | 测速 URL。 |

> 页面里的「概览」也会把设置写进 `state.json`；**options 里显式给出的键在每次宿主启动时会覆盖页面设置**。所以想让页面管理这些开关，就把 options 保持为默认的 `{"port":3488}`。

## 首次使用

1. 打开「代理中心」→ **配置** → 粘贴订阅链接 → **下载并添加**（或粘贴 Clash / mihomo YAML 保存）。新配置会自动设为当前配置。若「自动连接」已关闭且核心未运行，到「概览」点击电源按钮。
2. 首次启动核心会从官方 `MetaCubeX/mihomo` v1.19.33 Release 下载约 20 MB 的归档，**校验固定 SHA256** 后解压到 `/config/magpie/proxy-center/core/<平台>-<架构>/mihomo`。下载期间页面「核心状态」显示启动中；容器需要能访问 `github.com`。下载不了就看下文「常见问题」。
3. 核心就绪后：混合代理 `127.0.0.1:18090`（或顺延后的端口），控制器 `127.0.0.1:18091`（带随机 secret）。「概览」会显示版本号、端口、当前配置。
4. 若「接管 Magpie 全局代理」开着，Magpie 的 `settings.json` 的 `proxy` 会被写成 `http://127.0.0.1:<混合端口>`，Magpie 的模型请求就会走 mihomo。原来值会先被原样记住；停止核心、关闭插件或核心异常退出时只在「当前值仍是我们写入的那个」时才还原，不会覆盖你手改的值。
5. **节点** 页中，点击手动组内的节点卡切换出口，点击卡片右侧的延迟值或「未测速」检查单个节点。「全部测速」会对各组的实际节点去重后并发测速。
6. **分流** 页：给某个 Magpie 供应商选节点 → 「应用」：会重载一次核心，为它开一个 `127.0.0.1:181xx` 的专用入站并改写 `providers.json` 里该供应商的 `proxy`。「清除」或停止核心时还原。

### 数据放在哪（都在容器的 `/config` 卷里）

```
/config/magpie/settings.json                       Magpie 全局设置（被接管的是 proxy 字段）
/config/magpie/providers.json                      供应商（分流的 proxy 字段）
/config/magpie/proxy-center/state.json             插件状态：设置、订阅列表、节点选择、还原备份
/config/magpie/proxy-center/profiles/<id>.yaml     订阅原文
/config/magpie/proxy-center/runtime/config.yaml    每次启动生成的 mihomo 运行配置
/config/magpie/proxy-center/runtime/core.log       mihomo 与插件日志（页面「日志」页读取）
/config/magpie/proxy-center/core/<平台>-<架构>/mihomo   已校验的核心
/config/magpie/proxy-center/GeoSite.dat、geoip.metadb  从插件 data/ 复制的地理数据
```

## 它是怎么工作的

```
magpie web 浏览器
  └─ Magpie 页面 frame（sandbox allow-scripts，opaque origin，connect-src 'none'）
       ├─ 加载 page/index.html（boot.js）
       ├─ 读 window.magpie.service → 导航到 /_magpie/plugin/<tok>/_magpie/service/
       │     （桌面版没有 service，直接导航到 http://127.0.0.1:<port>/）
       └─ 本地服务（plugin/lib/service.mjs，只监听 127.0.0.1:<port>）
            ├─ GET /            → page/ui.html（不含令牌）
            ├─ GET /boot.js     → window.__PC_TOKEN__ = <每宿主随机 48 hex>
            ├─ POST /api/state  → 需要 X-PC-Token，返回快照（不含订阅原文、不含 secret）
            └─ POST /api/cmd    → 需要 X-PC-Token，执行 action（profiles.* / core.* / proxies.* / providerRoutes.* / settings.update / logs）
                 └─ ProxyCenterHost（lib/app.mjs）
                      ├─ mihomo 子进程（detached）：-d <dataDir> -f runtime/config.yaml
                      │    external-controller 127.0.0.1:<ctl>，secret 随机，allow-lan=false，bind-address=127.0.0.1
                      ├─ Magpie settings.json  ← 接管/还原 proxy
                      └─ Magpie providers.json ← 分流/还原 proxy
```

- 插件宿主进程死掉（Magpie 重启宿主、更新插件等）时，mihomo 以 `detached` 留在自己的会话里；新宿主通过 `core-info.json` + 控制器 `/version` 探测到它后直接**接管**，不会重复拉起，也保留已选节点与分流。探测不到才重新启动。
- 插件宿主收到 `SIGTERM`/`SIGINT`（插件被禁用、容器停止、options 变更触发重启）时会先停核心、还原 Magpie 的 `proxy` 与供应商 `proxy`，再退出。
- 页面每 2 秒 `POST /api/state` 轮询一次；命令返回后也会立即刷新。

## 安全设计（与 mojinhai/magpie-flclash 的差异）

先说明：**任何 Magpie 插件都以 Magpie 宿主用户的权限运行**，能读写 `/config`、能起子进程——这是 Magpie 插件模型本身决定的。以下只是本插件在自己能控制的范围内做的加固：

1. **核心来源可验证**：不内置来路不明的 `bin/mihomo`（mojinhai 的仓库里带了一个 56 MB 的 `bin/mihomo`，普通用户无法核对它是什么）。本插件首次运行时从官方 `MetaCubeX/mihomo` Release 下载 v1.19.33，并按 `lib/core.mjs` 中写死的 SHA256 校验，校验不过直接拒绝；也支持 `corePath` 指向你自己验证过的二进制。
2. **页面令牌不落 HTML、不进 URL、也没有匿名 GET**：令牌是每个宿主进程随机生成的 48 位 hex，只由 `GET /boot.js`（`Cache-Control: no-store`）交给页面，请求时放在 `X-PC-Token` 头里。`/api/state` 以前是匿名 GET，现在只允许带令牌的 POST；`/api/*` 的 GET 一律 405。快照里不包含订阅 YAML 原文与 mihomo 控制器 secret。
3. **CORS 只给沙箱页面**：只有 `Origin: null`（`sandbox="allow-scripts"` 的 opaque origin）的 `/api/*` 响应和预检才带 `Access-Control-Allow-Origin: null`；外站 Origin 的 `/api/*` 直接 403；静态页面不带任何 CORS 头。直接从 `http://127.0.0.1:<port>/` 打开页面（同源）也允许，方便你在服务器本机用 SSH 隧道调试。
4. **Host 校验**：请求的 `Host` 必须是 `127.0.0.1:<port>` / `localhost:<port>` / `[::1]:<port>`，挡住 DNS rebinding。
5. **接管前的原值备份**：写 Magpie `settings.json` 的 `proxy` 前原样记住原值（包括你原来指向 FlClash 的 `http://127.0.0.1:7890`）；还原只在当前值仍等于我们写入的值时进行。宿主被强杀导致备份残留时，下一次接管会以当前值为新基准，不会把你后来手改的值当成我们的值覆盖掉。供应商 `proxy` 同理。
6. **还原不漏**：除了停止核心，核心异常退出、宿主 `SIGTERM` 也会还原 Magpie 全局 `proxy` **和所有供应商 `proxy`**（mojinhai 版本里核心停止后供应商 proxy 仍指向死端口）。
7. **订阅按不可信输入处理**：`buildMihomoConfig` 剥离 `tun`、`port`/`socks-port`/`redir-port`/`tproxy-port`/`mixed-port`、`external-controller*`、`external-ui`、`listeners`、`dns.listen`、`geox-url`、`interface-name`、`iptables`、`ebpf` 等字段，再强制写入回环绑定、随机 `secret`、`allow-lan: false`、`geo-auto-update: false`；订阅里的 HTML 错误页、缺 `name` 的节点、非对象 YAML 会在添加时被拒绝。
8. **界面只按文本渲染**：节点名、分组名、供应商名、订阅名全部通过 `textContent`/文本节点写入，不拼 `innerHTML`，订阅起恶意名字也注入不了脚本。删除确认是页内二次点击（沙箱 iframe 里 `window.confirm` 会被静默拦截）。
9. **没有 WMI / 隐藏守护进程**：mojinhai 在 Windows 上通过 WMI 创建隐藏 watchdog 进程；本插件没有常驻守护进程。Linux 容器里靠 detached 核心 + 下一次宿主启动时接管，插件被禁用时靠宿主 `SIGTERM` 清理（若被 `SIGKILL` 强杀，核心会继续运行，直到用页面停止或下次宿主启动；`docker stop` 时容器内所有进程都会结束）。

## 常见问题

**核心下载失败（中心一直「启动中」然后报错）**

- 添加订阅/保存 YAML 后配置会**立刻保存并显示**，核心在后台启动（首次启动需要从 GitHub 下载 mihomo 时，页面顶部状态显示「启动中…」，按钮本身不会卡住；下载完成或失败后页面会自动刷新，失败原因显示在顶部横幅和「日志」页）。
- 容器访问不了 `github.com`：把 mihomo v1.19.33 官方二进制放进容器（例如 `/config/mihomo/mihomo`），然后 `magpie plugin options magpie-proxy-center '{"port":3488,"corePath":"/config/mihomo/mihomo"}'`；或者把二进制放到插件的 `bin/mihomo`（Windows 为 `bin/mihomo.exe`）。也支持 `mihomo-linux-amd64-compatible`（老 CPU）与 `arm64`。
- 你可以自己在有网的机器上下载并核对 `lib/core.mjs` 里的 SHA256。

**订阅下载失败**

- 点击「下载并添加」后按钮会立刻变成「下载中…」并禁用（最多等 30 秒）。下载失败时红色提示会显示在页面右下角，例如 `订阅下载失败：HTTP 403`、`订阅下载失败：The operation timed out`、`返回的是 HTML 页面…`。
- 订阅由运行插件的 Magpie 宿主下载。Windows 桌面版使用本机网络，Docker 部署使用容器网络。如果宿主无法访问订阅站，可以先在「粘贴 YAML 配置」中导入已下载的配置。
- 返回 HTML（登录页/错误页）会被识别并提示。

**页面显示 127.0.0.1 无法访问或 `ERR_HTTP_RESPONSE_CODE_FAILURE`**

- 远程浏览器中的 `127.0.0.1` 指向浏览器所在的电脑。请确认 Magpie 支持 `magpie.page.service`，并且插件选项中保留了 `port`，以便通过 `magpie.service` 访问容器内的服务。
- 直连 3488 只对运行 Magpie 的机器（或 SSH 端口转发）有意义：`ssh -L 3488:127.0.0.1:3488 <服务器>`。

**改了 options 之后页面打不开**

- 多半是 options 里漏了 `"port":3488`，导致 Magpie 不知道服务的端口。用完整 JSON 重新设置。

**停止/重启行为**

- 「停止」：停掉 mihomo，还原 Magpie `proxy` 与所有供应商 `proxy`（配置、节点选择、分流规则都保留在 `state.json`，下次启动自动重新应用）。
- 「重启」：重新生成 `runtime/config.yaml` 并启动核心，期间保留 Magpie `proxy`（同一端口通常不变）；失败时会还原。
- 容器重启：Magpie 与 mihomo 都结束；`docker start` 后打开页面（或等 Magpie 拉起宿主）自动重新接管。

**日志在哪**

- 页面「日志」页；或 `docker exec <容器> tail -n 200 /config/magpie/proxy-center/runtime/core.log`。

## 限制

- 「全部测速」等待所有节点测试完成后一次返回结果。`GLOBAL` 只在全局模式下展示。插件仅为 Magpie 及其供应商提供本地混合端口，不提供系统代理或 TUN。
- 同一份 `state.json` + 默认端口 3488 只适合跑一个实例；多个 Magpie 容器请各自设不同的 `port`、`mixedPort`、`controllerPort`。
- 官方 mihomo 没有 Windows arm64 构建；该平台请用 `corePath`。Linux x64/arm64、macOS x64/arm64、Windows x64 会自动下载。
- 随包只带 `GeoSite.dat` 和 `geoip.metadb`；订阅里若用到 `ASN` 规则或 `geodata-mode` 下的 `GeoIP.dat`，需要把对应文件放进 `data/` 或 `<dataDir>`（否则 mihomo 会按其默认地址自行下载）。
- 已在 Windows x64 上使用 Node 24、Bun 1.3 和真实 mihomo 核心进行测试。Linux 容器内的核心下载和运行尚未实测。

## 开发与测试

```powershell
Set-Location -LiteralPath 'D:\magpie-flclash'
npm test
```

测试覆盖：`lib/config.mjs` 字段剥离/补全/监听器；`lib/subscription.mjs` Base64/YAML/HTML/错误处理；`lib/magpie.mjs` 接管与还原（含用户手改、陈旧备份、供应商字段）；`lib/state.mjs` 原子读写与脏数据清洗；`lib/core.mjs` 固定 SHA、平台识别、zip 解包、核心定位、PID 终止；`lib/api.mjs`；`lib/service.mjs` 令牌/CORS/Host/Origin/405/静态资源与真实 `ProxyCenterHost` 的 HTTP 全链路；`lib/app.mjs` 停止/异常退出还原、选项合并、快照不泄露 secret。

另外做过的冒烟（不在单测里，需要真实的 mihomo v1.19.33 二进制与 Chrome）：

- 用官方 v1.19.33 Windows 核心跑通：添加配置→自动启动核心（354 ms 就绪）、`tun`/`dns.listen` 被剥离、接管 `settings.json`、控制器列出分组、切换节点、供应商分流（核心日志出现 `Mixed(http+socks)[pc-p1] proxy listening at: 127.0.0.1:18100` 且端口可连）、停止后核心退出并还原 `settings.json` 与 `providers.json`、再次启动恢复接管/分流/节点选择（20 项断言）。
- 通过真实插件入口 `index.mjs`（导出函数 + HTTP API）在 Node 24 与 Bun 1.3.14 下各跑通 14 项断言。
- 无头 Chrome 打开页面，依次操作概览/配置/节点/分流/日志：模式切换、节点切换、单节点测速、供应商应用分流、两次点击删除、YAML 预览，0 运行时异常、0 console error。

## 许可

GPL-3.0-only，见 `LICENSE`；第三方组件见 `THIRD-PARTY-NOTICES.md`。
