# 第三方声明、知识产权与开源致谢

本项目代码与原创整理的中文扩展词包以 [MIT License](./LICENSE) 开源。**但 MIT 协议不覆盖以下第三方权利内容**，请使用者务必知悉：

## 1. 桌游原作权利归属

- **Codenames（行动代号）** 桌游及其规则、名称、商标、官方卡面设计版权归 **Czech Games Edition（CGE）** 及原作者 **Vlaada Chvátil** 所有。
- 本项目是面向本地家庭/朋友聚会的**非官方、非商业**局域网复刻实现，与 CGE 无隶属或授权关系。
- 在线参考产品：<https://codenames.game/> ｜ 官方 FAQ：<https://codenames.game/faq>
- 规则参考：<https://www.czechgames.com/games/codenames>

## 2. 官方中文词包（`data/words/official-zh.json`）

- 官方中文词包「行动代号」（400 词）的版权归 CGE 所有。该文件由 `tools/fetch-official-pack.js` 从 `codenames.game` 对外提供的网页静态资源中提取，**仅供用户在本地个人游玩使用**。
- 该文件已列入 `.gitignore`，**不随本开源仓库分发**，也不适用本项目的 MIT 许可证。从 Git 克隆本项目的用户可运行 `npm run fetch-official-pack` 自行在本地获取（需能访问 `codenames.game`），或直接使用仓库自带的 11 套原创中文扩展词包（2,163 词）。
- 用户自行放入 `data/words/` 的第三方词包，其版权归各自作者所有，由用户自行确认使用范围。

## 3. 开源参考项目（架构与玩法思路参考）

我们在实现前参考了以下开源项目的公开设计与代码结构，**本项目所有服务端与前端代码均为重新编写，未直接复制以下项目的源码文件**：

1. **`rodohanna/OpenCodenames`**（<https://github.com/rodohanna/OpenCodenames>）
   - 参考点：服务端按角色做状态投影（公开视图只返回已翻牌颜色，队长视图返回完整密钥卡；游戏结束时公开全部底牌用于复盘）、Hub 广播模型。
   - 注意：该仓库未附带开源许可证文件，因此本项目仅借鉴抽象设计思想，不复制其 Go/React 代码或词表。

2. **`koosvary/codenames`**（<https://github.com/koosvary/codenames>，MIT License）
   - 参考点：多扩展词包（vanilla / duet / deep undercover）的组织方式、`hardMode` 等规则开关、时间戳去重防乱序思想。本实现改用单调递增 `rev` 序号与草稿副本事务替代其文件读写与客户端隐藏方案（原实现把未翻牌颜色发给浏览器再靠 CSS 隐藏，存在泄密风险，本项目在服务端彻底剥离）。
   - 同时在其基础上补齐了它不具备的能力：局域网 `0.0.0.0` 绑定（原实现只绑 `localhost`）、防爆破登录限流、撤销/重做与后台调试接口。

   MIT 许可声明（`koosvary/codenames`）：
   > MIT License — Copyright (c) 2018 Lachlan Meyer
   > Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.

3. **`codenames.game` 在线版前端公开逻辑**
   - 参考点：词包混入档位概念（many / some / few / add）、卡牌讨论标签（tag）、手掌确认翻牌交互、色盲辅助符号开关。本项目的混入算法改写为权重 + 最大余数法配额分配，与官方实现代码不同。

## 4. 运行时依赖许可证

### `qrcode-generator`（`2.0.4`）

- 仓库：<https://github.com/kazuhikoarase/qrcode-generator>
- 头部声明与许可证：MIT License
- 原始版权信息：

```
QR Code Generator for JavaScript
Copyright (c) 2009 Kazuhiko Arase
URL: http://www.d-project.com/
Licensed under the MIT license: http://www.opensource.org/licenses/mit-license.php

The word 'QR Code' is registered trademark of DENSO WAVE INCORPORATED
http://www.denso-wave.com/qrcode/faqpatent-e.html
```

MIT 许可全文与项目根目录 `LICENSE` 中的条款一致。

## 5. 开发与测试依赖

- `playwright-core`（仅 `devDependencies`，用于 E2E 自动化测试，运行游戏不加载）：Apache-2.0 License，Copyright Microsoft Corporation。
