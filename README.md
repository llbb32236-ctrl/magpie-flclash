# Magpie 代理中心

在 [Magpie](https://github.com/yetone/magpie) 内管理 mihomo 订阅、切换节点、配置供应商分流。支持 **Windows x64 桌面版** 和 **Linux Docker 容器里的 Magpie Web**。插件只监听 `127.0.0.1`，不修改系统代理，不开 TUN。

## 快速安装

在 Magpie 的「插件 → 发现」中填写以下地址并安装。

```text
github:llbb32236-ctrl/magpie-flclash
```

打开「代理中心 → 配置」添加 Clash / mihomo 订阅或粘贴 YAML，再到「概览」确认运行状态。首次启动需要下载 mihomo。启用「接管 Magpie 全局代理」后，Magpie 的代理设置会随核心状态切换。

仓库名为 `magpie-flclash`，插件内部包名为 `magpie-proxy-center`。本项目参考了 `mojinhai/magpie-flclash` 的使用方式，两者默认使用相同的本地服务端口，请避免同时启用。

## 代理中心 1.3.0

- **概览** 显示当前节点、策略路径、已测延迟、运行时长、上传下载曲线和 TCP / UDP 连接数。点击节点名称进入对应策略组，点击电源按钮启动或停止核心。核心信息卡右上角的「…」可查看插件版本、端口和数据目录。
- **概览 · 当前配置** 显示套餐流量进度条：读取订阅响应里的 `Subscription-Userinfo`（已用 / 总量 / 到期时间）和订阅提示里的剩余、已用流量。订阅没给总量时，可点「设置总量」手填套餐额度（GB），清空即取消。
- **配置** 支持 Clash / mihomo 订阅和本地 YAML。列表只显示订阅来源域名，原链接保存在本地用于更新。能识别的流量、重置日、到期日等提示单独展示。查看原文时请注意保护节点凭据。
- **节点** 每次只展开一个策略组，支持名称和协议搜索、按延迟或名称排序。手动组可以选择节点，自动组由核心决定出口。订阅提示项不参与列表展示和测速，原始配置及核心选路保持不变。还可以「新建策略组」，按地区匹配或手动勾选节点，保存后写入运行配置，不改动订阅原文。
- **本组测速** 只测试当前策略组的直接成员，逐个显示延迟，进度条同步更新成功和失败数量。可随时停止，结束后可收起结果。
- **分流** 可以搜索供应商，并给供应商固定一个节点或策略组。插件将供应商的 `proxy` 指向回环地址上的专用混合端口（从 18100 开始），清除分流或停止核心后还原原值。
- **日志** 显示最近 300 行，支持关键词和日志级别筛选、暂停更新和跳到最新。
- **外观** 右上角可选跟随系统、浅色或深色，并提供珊瑚红、海湾蓝、松石绿、鸢尾紫四种主题色。外观保存在插件自己的状态文件中，同一实例的不同浏览器共享该设置。切换外观不会启停核心或修改代理。

### 如何读懂概览

规则模式下，顶部卡片沿 `MATCH` 或 `FINAL` 规则对应的策略组逐层查找节点。若没有兜底规则，优先展示主手动组。其他规则或独立分流可能使用不同节点，以「实时连接」中的实际出口为准。全局模式跟随 `GLOBAL`，直连模式显示直连。负载均衡和链式代理不会被标成单一固定节点。

速率由 mihomo 的累计流量差值计算，约每两秒采样一次，曲线和峰值展示最近 30 个样本。首次采样、核心停止或统计不可用时显示「—」。连接表只汇总当前活跃连接的出口、策略组、连接数和字节数，不显示访问域名或进程名。核心日志仍可能包含访问记录。

### 自建策略组

1. 在「节点」页点「新建策略组」，用「按地区匹配」选择美国、香港等一个或多个地区，核对下方的节点预览。匹配依据是订阅提供的节点名称、地区代码、旗帜和常见城市名，无法确认真实的出口地理位置。订阅更新后会按地区重新匹配。
2. 也可以用「手动勾选」搜索、全选搜索结果或逐个勾选。手选组按节点全名保存，更新后暂时跳过已失效的名字，改名的节点需要重新勾选。
3. 「仅保存」保留当前选择，「保存并使用」把新组切到主策略组上。以后可在节点页点带闪电图标的组，再点「使用此组」，也可以在主策略组中直接选择它。通过「编辑」可修改名称、成员或删除分组。
4. 每份订阅的自建组单独保存在本机，订阅原文保持不变。客户端只在运行配置中加入 [mihomo 自动选择组](https://wiki.metacubex.one/config/proxy-groups/url-test/)，保留原始订阅文件。默认在组内按延迟优选，检查间隔 5 分钟，启用按需检测，切换容差 30 毫秒。
5. 「失败立即复测」默认开启：收到 mihomo 报告的 TCP 或 UDP 拨号失败后，会检查实际使用的策略链并触发组内复测。原节点确实不可用时，后续连接可使用组内其他可用节点。对同一节点 10 秒内的重复报错会合并。

若订阅更新后出现与自建组同名的新节点或策略组，更新会被拦下并提示先改名，避免互相覆盖。

## 从 1.1 / 1.2 升级

1. 保留原来的 `proxy-center` 数据目录与订阅，先更新插件。已缓存的同版本官方核心会原地校验，无需重新下载。
2. 在 Magpie 中停用再启用插件，重新打开整个页面。停用时代理会短暂停止，请避开正在处理的模型请求。概览 → 核心信息 →「…」中应显示插件版本 `1.3.0`。
3. 公网 HTTPS 订阅和普通 Clash YAML 无需新增设置。检查以下三个例外。
   - 使用内网、明文 HTTP 或私有 DNS 地址的订阅时，在管理员选项 `trustedSubscriptionOrigins` 中逐个指定可信来源，详见下文。
   - 自己提供的核心若不属于本版固定的五个构建，需要管理员同时提供可执行文件的 `coreSha256`。
   - 若管理员为宿主进程配置了 `MAGPIE_PROXY_CENTER_KEY`，打开新页面时需手动解锁。默认不启用额外口令。

配置列表的「查看」会按需取得包含节点凭据的原文，收起或离开配置页后清除页面预览。旧订阅可通过「更新订阅」刷新套餐提示。

## 目录结构

```
magpie-flclash/
├─ package.json            Magpie 插件清单（magpie.page / magpie.options）
├─ index.mjs               插件宿主入口：启动本地服务、后台启动 mihomo
├─ lib/
│  ├─ service.mjs          127.0.0.1 上的页面与 API 服务（令牌 / CORS / Host 校验）
│  ├─ app.mjs              控制器：配置、核心生命周期、接管与还原
│  ├─ config.mjs           从允许的订阅字段生成 mihomo 运行配置
│  ├─ core.mjs             核心定位、SHA256 校验下载、启动/就绪/终止
│  ├─ api.mjs              mihomo 外部控制器客户端
│  ├─ groups.mjs           自建策略组：地区匹配、节点目录、写入运行配置
│  ├─ quota.mjs            套餐用量：订阅响应头与提示行的解析
│  ├─ failover.mjs         失败立即复测：监听核心拨号失败并复测本组
│  ├─ magpie.mjs           对 Magpie settings.json / providers.json 的可还原修改
│  ├─ subscription.mjs     订阅与 YAML 解析限制
│  ├─ download.mjs         受限 HTTP(S) 下载与解压
│  ├─ targets.mjs          来源、域名和 IP 策略
│  ├─ diagnostics.mjs      日志脱敏、滚动及按需读取
│  ├─ state.mjs            状态持久化（原子写入）
│  └─ js-yaml.mjs          YAML 解析（MIT，nodeca/js-yaml）
├─ page/
│  ├─ index.html + boot.js 入口页：把 Magpie 沙箱 frame 带到本地服务
│  ├─ ui.html + app.js + group-editor.js + style.css + icon.svg   真正的界面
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
| `corePath` | 空 | 仅管理员可指定已有的 mihomo 可执行文件，容器中请使用容器内路径。 |
| `coreSha256` | 空 | 自定义核心或 `bin/` 构建的 64 位十六进制 SHA-256。校验的是解压后的程序。 |
| `trustedSubscriptionOrigins` | `[]` | 允许访问的额外 HTTP(S) 来源。精确匹配协议、域名和端口，不含路径、查询参数、用户名或密码。 |
| `autoStart` | `true` | 宿主启动时自动连接（有当前配置就启动核心）。 |
| `takeOverMagpie` | `true` | 核心就绪后把 Magpie `settings.json` 的 `proxy` 指向本地混合端口。 |
| `mode` | `rule` | 初始/覆盖代理模式：`rule` / `global` / `direct`。 |
| `mixedPort` | `18090` | 首选混合端口（被占用时自动顺延）。 |
| `controllerPort` | `18091` | 首选 mihomo 外部控制器端口（被占用时顺延）。 |
| `delayTestUrl` | `https://www.gstatic.com/generate_204` | 测速 URL。 |

> 页面里的「概览」也会把设置写进 `state.json`；**options 里显式给出的键在每次宿主启动时会覆盖页面设置**。所以想让页面管理这些开关，就把 options 保持为默认的 `{"port":3488}`。

### 私有订阅与管理密钥

私有订阅只允许管理员在 Magpie 的插件选项中添加例外。下面仅为格式示例，请替换为实际可信地址。修改选项时合并原有字段，保留 `port`。

```json
{
  "port": 3488,
  "trustedSubscriptionOrigins": ["https://subscriptions.example.internal:8443"]
}
```

添加来源会同时信任该来源下的其他路径。请勿授权不可信站点、本地管理服务或元数据服务。普通公网 HTTPS 域名无需加入。若网络开启了 Fake-IP，优先将订阅域名加入真实 IP 解析列表。下载与更新会检查地址，使用已保存的订阅启动核心时不重新下载主订阅。

默认适合单用户、可信主机。共享设备可在启动 Magpie 前为插件宿主设置环境变量 `MAGPIE_PROXY_CENTER_KEY`，使用随机长密钥并确保它传给 Bun 进程。重新加载插件后在新页面确认出现解锁框，未出现则说明此保护未生效。密钥不会保存到浏览器本地存储或传给 mihomo。仅在本机回环或经 HTTPS 的可信连接中输入管理密钥。切勿将密钥写在仓库、网页参数或订阅中。

## 首次使用

1. 打开「代理中心」→ **配置** → 粘贴订阅链接 → **下载并添加**（或粘贴 Clash / mihomo YAML 保存）。新配置会自动设为当前配置。若「自动连接」已关闭且核心未运行，到「概览」点击电源按钮。
2. 首次启动核心会从官方 `MetaCubeX/mihomo` v1.19.33 Release 下载约 20 MB 的归档，**校验固定 SHA256** 后解压到 `/config/magpie/proxy-center/core/<平台>-<架构>/1.19.33/mihomo`。下载期间页面「核心状态」显示启动中；容器需要能访问 `github.com`。下载不了就看下文「常见问题」。
3. 核心就绪后：混合代理 `127.0.0.1:18090`（或顺延后的端口），控制器 `127.0.0.1:18091`（带随机 secret）。「概览」会显示版本号、端口、当前配置。
4. 若「接管 Magpie 全局代理」开着，Magpie 的 `settings.json` 的 `proxy` 会被写成 `http://127.0.0.1:<混合端口>`，Magpie 的模型请求就会走 mihomo。原来值会先被原样记住；停止核心、关闭插件或核心异常退出时只在「当前值仍是我们写入的那个」时才还原，不会覆盖你手改的值。
5. **节点** 页中，点击手动组内的节点卡切换出口，点击卡片右侧的延迟值或「未测速」检查单个节点。「本组测速」只测试当前组的直接成员，按名称去重，跳过子策略组、直连、拒绝和订阅提示。搜索仅过滤显示，不改变测速范围。
6. **分流** 页：给某个 Magpie 供应商选节点 → 「应用」：会重载一次核心，为它开一个 `127.0.0.1:181xx` 的专用入站并改写 `providers.json` 里该供应商的 `proxy`。「清除」或停止核心时还原。

### 数据放在哪（都在容器的 `/config` 卷里）

```
/config/magpie/settings.json                       Magpie 全局设置（被接管的是 proxy 字段）
/config/magpie/providers.json                      供应商（分流的 proxy 字段）
/config/magpie/proxy-center/state.json             插件状态：设置、订阅列表、节点选择、还原备份
/config/magpie/proxy-center/profiles/<id>.yaml     订阅原文
/config/magpie/proxy-center/runtime/config.yaml    每次启动生成的 mihomo 运行配置
/config/magpie/proxy-center/runtime/core.log       mihomo 与插件日志（页面「日志」页读取）
/config/magpie/proxy-center/core/<平台>-<架构>/1.19.33/mihomo   已校验的核心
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
            ├─ GET /            → 动态生成页面会话，每页独立、不可缓存
            ├─ POST /api/state  → 需要 X-PC-Token，返回快照（不含订阅原文、不含 secret）
            └─ POST /api/cmd    → 需要 X-PC-Token，执行 action（profiles.* / core.* / proxies.* / providerRoutes.* / settings.update / logs）
                 └─ ProxyCenterHost（lib/app.mjs）
                      ├─ mihomo 子进程（detached）：-d <dataDir> -f runtime/config.yaml
                      │    external-controller 127.0.0.1:<ctl>，secret 随机，allow-lan=false，bind-address=127.0.0.1
                      ├─ Magpie settings.json  ← 接管/还原 proxy
                      └─ Magpie providers.json ← 分流/还原 proxy
```

- 插件优先启动网页服务，按需加载管理模块和 YAML 解析器。核心启动或下载在后台进行，不阻塞网页。轮询会检查控制器、混合代理端口、首个策略组及分流监听，确认就绪后再接管。
- 接管已有进程时核对持久化记录、控制器、端口和版本响应。Linux 还会核对启动参数。停止时不会单凭磁盘中的进程号结束进程。
- 正常退出会尝试停止核心并还原代理。若宿主被强制结束，无法保证立即清理，下次启动会检查残留备份和核心。
- 在核心启动时，页面会按 100、200、400、800 毫秒的间隔逐步检查就绪状态，避免等到下一次常规轮询。正常运行后约每两秒刷新，页面隐藏时暂停。只有日志页才请求日志内容。

## 安全设计与边界

1. **访问范围**　本地服务绑定回环地址，校验 Host、来源、请求方法、JSON 类型与体积。沙箱需要 `Origin: null`，因此不把来源当作登录证明。每次加载文档都分配随机会话，空闲一小时后失效。服务不再通过可跨站嵌入的脚本下发令牌。保留 Magpie 登录认证，避免对外映射 `3488`、核心端口及分流端口。
2. **管理权限**　普通页面设置仅允许更改模式、接管开关和自动连接。主题独立保存。程序路径、摘要、测速地址、端口及受信来源由管理员设置。未配置管理密钥时，可以直接访问回环服务的本机进程仍在信任范围内。
3. **核心校验**　版本固定为 `v1.19.33`，下载先核验压缩包，启动前核验可执行文件。缓存、插件 `bin/` 及管理员指定的核心都要通过校验。摘要不匹配时拒绝运行。子进程只继承必要环境变量。
4. **订阅下载**　直接订阅下载默认只允许公网 HTTPS，检查每次跳转、拒绝 HTTPS 降级，连接到已检查的解析地址并校验证书。总超时 30 秒，最多 5 次重定向，响应及解压后均限制 8 MiB，网页命令体限制 2 MiB。YAML 解析有深度和展开预算。替换已存配置前先校验输入。
5. **运行配置**　保留节点、策略组、规则、DNS、嗅探及常用路由参数。忽略外部控制、TUN、额外监听和隧道等输入。远程规则集与代理集合检查 URL 和存储路径，后续是 mihomo 自行解析、连接与更新，不能把插件下载器的保护等同于容器级出站隔离。只使用可信订阅。
6. **文件和日志**　完整订阅地址、节点凭据仍需保存在本地以支持无人值守启动和更新，未做静态加密。Linux 下插件私有目录限制为 `0700`，状态及新写入的敏感文件为 `0600`，Windows 依赖用户目录 ACL。日志脱敏并在约 4 MiB 时滚动，最多读取文件末尾 256 KiB、300 行。日志仍可能包含访问域名。请保护数据卷与备份。
7. **配置还原**　写入代理前持久化原值。若文件在读取后发生变化，放弃本次覆盖。恢复时仅处理仍等于本插件所写的字段。损坏的配置不会用空数据覆盖。请勿让多个实例同时管理同一数据目录。
8. **部署边界**　插件宿主需要读取 Magpie 配置文件。容器请使用低权限用户，避免特权模式、Docker 套接字和不必要的目录挂载。插件不能替代操作系统的访问控制、网络出口策略和 Magpie 本身的认证。

## 常见问题

**核心下载失败（中心一直「启动中」然后报错）**

- 添加订阅/保存 YAML 后配置会**立刻保存并显示**，核心在后台启动（首次启动需要从 GitHub 下载 mihomo 时，页面顶部状态显示「启动中…」，按钮本身不会卡住；下载完成或失败后页面会自动刷新，失败原因显示在顶部横幅和「日志」页）。
- 容器访问不了 `github.com`：把 mihomo v1.19.33 官方二进制放进容器（例如 `/config/mihomo/mihomo`），然后 `magpie plugin options magpie-proxy-center '{"port":3488,"corePath":"/config/mihomo/mihomo"}'`；或者把二进制放到插件的 `bin/mihomo`（Windows 为 `bin/mihomo.exe`）。也支持 `mihomo-linux-amd64-compatible`（老 CPU）与 `arm64`。
- 非默认构建请从可信发布渠道核对解压后的文件摘要，将其填写到管理员选项 `coreSha256`。不要直接信任校验失败的文件。使用官方固定构建时无需手动填写。

**订阅下载失败**

- 点击「下载并添加」后按钮会立刻变成「下载中…」并禁用（最多等 30 秒）。下载失败时红色提示会显示在页面右下角，例如 `订阅下载失败：HTTP 403`、`订阅下载失败：The operation timed out`、`返回的是 HTML 页面…`。
- 订阅由 Magpie 宿主直接下载。确认主机或容器可访问订阅站。内网地址需显式授权来源。不能直接下载时，可粘贴可信的 YAML。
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

- 「本组测速」最多同时测 4 个节点，单个节点超时 5 秒。进度条实时显示已完成、测速中、成功和失败数量。点击「停止」后不再发起新测试，已发出的请求会收尾。结束后可点击「收起」。
- `GLOBAL` 只在全局模式下展示。插件仅为 Magpie 及其供应商提供本地混合端口，不提供系统代理或 TUN。
- 同一份 `state.json` + 默认端口 3488 只适合跑一个实例；多个 Magpie 容器请各自设不同的 `port`、`mixedPort`、`controllerPort`。
- 官方 mihomo 没有 Windows arm64 构建；该平台请用 `corePath`。Linux x64/arm64、macOS x64/arm64、Windows x64 会自动下载。
- 随包只带 `GeoSite.dat` 和 `geoip.metadb`；订阅里若用到 `ASN` 规则或 `geodata-mode` 下的 `GeoIP.dat`，需要把对应文件放进 `data/` 或 `<dataDir>`（否则 mihomo 会按其默认地址自行下载）。
- 已在 Windows x64 的 Node 24、Bun 1.3 与 Bun 1.5，以及 WSL Ubuntu 24.04 中验证真实 mihomo 核心。WSL 验证不等同于在特定 Linux Docker 环境中直接部署。

## 开发与测试

```powershell
Set-Location -LiteralPath 'D:\magpie-flclash'
npm test
```

测试覆盖：`lib/config.mjs` 字段剥离/补全/监听器；`lib/subscription.mjs` Base64/YAML/HTML/错误处理；`lib/magpie.mjs` 接管与还原（含用户手改、陈旧备份、供应商字段）；`lib/state.mjs` 原子读写与脏数据清洗；`lib/core.mjs` 固定 SHA、平台识别、zip 解包、核心定位、PID 终止；`lib/api.mjs`；`lib/service.mjs` 令牌/CORS/Host/Origin/405/静态资源与真实 `ProxyCenterHost` 的 HTTP 全链路；`lib/app.mjs` 停止/异常退出还原、选项合并、快照不泄露 secret。

额外的隔离测试使用真实 mihomo v1.19.33 和无头浏览器。

- 用官方 v1.19.33 Windows 核心跑通：添加配置→自动启动核心、`tun`/`dns.listen` 被剥离、接管 `settings.json`、控制器列出分组、切换节点、供应商分流（核心日志出现 `Mixed(http+socks)[pc-p1] proxy listening at: 127.0.0.1:18100` 且端口可连）、停止后核心退出并还原 `settings.json` 与 `providers.json`、再次启动恢复接管/分流/节点选择（20 项断言）。
- 通过真实插件入口 `index.mjs`（导出函数 + HTTP API）在 Node 24 与 Bun 1.3.14 下各跑通 14 项断言。
- 无头 Chrome 打开页面，依次操作概览/配置/节点/分流/日志：模式切换、节点切换、单节点测速、供应商应用分流、两次点击删除、YAML 预览，0 运行时异常、0 console error。

## 许可

GPL-3.0-only，见 `LICENSE`；第三方组件见 `THIRD-PARTY-NOTICES.md`。
