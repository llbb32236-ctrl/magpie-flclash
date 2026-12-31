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
  SHA256 校验归档及解压后的可执行文件。新缓存位于 `<配置目录>/proxy-center/core/<平台>-<架构>/<版本>/`。
  旧缓存仍可通过固定的可执行文件摘要核验。非默认构建由管理员指定 `corePath` 和 `coreSha256`。
- 源码：https://github.com/MetaCubeX/mihomo/tree/v1.19.33

## js-yaml

- 项目：nodeca/js-yaml — https://github.com/nodeca/js-yaml
- 许可：MIT
- 版本：4.3.3，取自 npm 官方包 `js-yaml@4.3.3` 的 `dist/js-yaml.mjs`，未修改。
- 用法：解析导入的 Clash / mihomo YAML 配置，随包文件为 `lib/js-yaml.mjs`。
- 单文件 SHA-256：`1b05350b86cc631f5f6329311ea5b1222b0da672dbc769076762782e01e91952`
- npm 完整性：`sha512-Ba8qCsNXxvfnGJyExbqwstn5IFwq8XC2HkzWmJasttDy0B+wDPhZ6CfwcSpSUcgjChic8VBPQG0yumFhofT0rQ==`

```text
(The MIT License)

Copyright (C) 2011-2015 by Vitaly Puzrin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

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
