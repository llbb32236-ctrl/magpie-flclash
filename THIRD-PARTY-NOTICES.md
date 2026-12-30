# 第三方组件声明

本插件（`magpie-proxy-center`，代理中心）的原创代码以 GPL-3.0-only 发布（见 `LICENSE`）。
它**没有**复制 `mojinhai/magpie-flclash`、`WaterFloat/magpie-flclash` 或 `dsh-flclash` 的源码；
功能模型（Magpie 页面插件 + 本地 HTTP 服务 + mihomo 核心 + 接管 Magpie 代理）是公开的插件模式，
本项目的实现、安全模型和页面均为重写。下列第三方组件随插件一起使用或分发：

## mihomo

- 项目：MetaCubeX/mihomo — https://github.com/MetaCubeX/mihomo
- 版本：v1.19.33
- 许可：GPL-3.0
- 用法：插件**不内置**核心二进制。首次启动时从官方 GitHub Release 下载对应平台的归档
  （`mihomo-<os>-<arch>[-compatible]-v1.19.33.gz/.zip`），按 `lib/core.mjs` 中固定的
  SHA256 校验通过后才解压、赋权并运行；缓存位置为 `<配置目录>/proxy-center/core/<平台>-<架构>/`。
  也可以用插件选项 `corePath` 指定你自己已有的 mihomo 可执行文件，或把二进制放到
  `<插件目录>/bin/mihomo`（Windows 为 `bin/mihomo.exe`）。
- 源码：https://github.com/MetaCubeX/mihomo/tree/v1.19.33

## js-yaml

- 项目：nodeca/js-yaml — https://github.com/nodeca/js-yaml
- 许可：MIT
- 用法：解析导入的 Clash / mihomo YAML 配置，打包为 `lib/js-yaml.mjs`（单文件 ESM 构建，
  文件取自 `mojinhai/magpie-flclash` 随包携带的同一份 MIT 构建，未修改）。

## 地理数据库（GeoSite.dat / geoip.metadb）

- 文件：`data/GeoSite.dat`、`data/geoip.metadb`
- 来源：MetaCubeX/meta-rules-dat 的 release 构建 — https://github.com/MetaCubeX/meta-rules-dat
  （文件取自 `mojinhai/magpie-flclash` 随包的 `data/` 目录，内容与上游 release 一致）。
- 上游数据项目包括 MetaCubeX/meta-rules-dat、Loyalsoldier/v2ray-rules-dat 以及 MaxMind 等；
  再分发请遵循其各自许可。
- 用法：插件首次启动时把这两个文件复制到 mihomo 的工作目录，使默认规则
  （`GEOSITE,private,DIRECT`、`GEOSITE,cn,DIRECT`，以及订阅里的 `GEOIP` / `GEOSITE` 规则）
  无需联网下载即可生效。`GeoIP.dat`、`ASN.mmdb` 未随包携带：如果订阅用到 ASN 规则，
  mihomo 会按其默认 `geox-url` 自行下载，或可把它们放进 `data/`（或 mihomo 工作目录）。

## Magpie

- 项目：yetone/magpie — https://github.com/yetone/magpie
- 许可：见其仓库。
- 用法：本插件只是 Magpie 的一个页面插件，运行在 Magpie 提供的 Bun 宿主与沙箱页面框架内；
  不包含 Magpie 的代码。

## 全量许可文本

GPL-3.0 全文见 `LICENSE`。
