# 项目长期笔记 · tcb-shop-ai-generate（校园商场小程序）

## 交付载体约定（重要）

- 文档类交付物以**资料库云端文档为权威版本**，不再以本地 `docs/*.md` 为准。
- 已建立映射：
  - 《支付接入说明》→ 资料库节点 `LrVj7gfrAtoEJgMuDqfQud`（spaceId `gulFTaQDhXaZh1OPHmWjWI`，「我的资料」）
  - 《上线前缺口清单》→ 资料库节点 `BZ7yowqWZ0V5nisZItSyI9`（同空间根目录，与支付说明并列）
- 后续更新文档时：直接改云端 doc 的 block（文本块编辑），本地 md 只作为草稿源，改完不再单独交付本地文件。

## 项目技术约定

- 云开发环境：腾讯 CloudBase；支付走 `wxpayFunctions` 统一路由 + `wxpay_transaction_callback` 回调入账。
- 金额单位统一「分」：`totalAmount/goodsAmount/deliveryFee`；新订单 `items[].price` 为分并带 `priceUnit:'cent'`，历史订单单价为元（前端已兼容）。
- 订单状态枚举：`NOTPAY / PAID / SHIPPED / FINISHED / CLOSED / REFUNDED`（代码里是 FINISHED，不是 DONE）。
- 管理端鉴权：只认 `getWXContext().OPENID` + `admins` 集合，绝不接受前端传 openid。
- 配置集合 `config` 文档 `_id='app'`；流水集合 `payments`；管理员 `admins`。

## 云函数部署（重要，别再踩坑）

- **不要用微信开发者工具 CLI 部署含子目录的云函数**：它把任务转给 IDE 主进程打包，遇到子目录必报
  `EISDIR: illegal operation on a directory, read`；同一通道还会报 `getCloudAPISignedHeader failed: 41002`。
- **统一用 `node scripts/deploy-functions.js`**（内部走官方 `@cloudbase/cli` 的 `fn deploy --deployMode zip`），
  函数清单与 envId 在 `cloudbaserc.json`，`orderAutoClose` 的 5 分钟定时触发器也登记在里面。
- 首次/失效后登录：`npx @cloudbase/cli login --flow web`（device flow 在本机会被判定过期）。
- 环境 ID：`cloud1-3gilug07b1c4acc4`（ap-shanghai，Nodejs16.13）。
