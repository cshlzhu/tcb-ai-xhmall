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
