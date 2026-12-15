# Waterfish Game | 水鱼游戏

> 使用 React、TypeScript 与 Socket.IO 实现的 Web / H5 多人牌桌游戏 MVP，重点探索真实牌桌交互、多人实时同步与独立规则引擎。

[![GitHub stars](https://img.shields.io/github/stars/apexcheng/waterfish-game?style=social)](https://github.com/apexcheng/waterfish-game/stargazers)
[![GitHub forks](https://img.shields.io/github/forks/apexcheng/waterfish-game?style=social)](https://github.com/apexcheng/waterfish-game/network/members)
![React](https://img.shields.io/badge/React-19-blue)
![TypeScript](https://img.shields.io/badge/TypeScript-Frontend%20%26%20Backend-blue)
![Socket.IO](https://img.shields.io/badge/Realtime-Socket.IO-green)

A mobile-friendly multiplayer card-table prototype with a shared TypeScript rule engine, server-authoritative state, Socket.IO rooms and local game persistence.

## 关于项目

这个项目尝试把线下多人牌桌的体验搬到网页中，而不是只做一个自动计算牌型的工具。

目标是让多名玩家可以在手机或电脑上进入同一个房间，从发牌、组牌到每轮状态变化，都保持一致的游戏进度，并由服务端掌握真实牌局状态。项目仅作为娱乐游戏及实时应用开发练习，杯数作为游戏内记账单位，不提供真实金钱交易。

## 核心功能

| 能力 | 说明 |
| --- | --- |
| 多人房间 | 六位房间号、可扫码加入、固定座位 |
| 自动 / 手动发牌 | 庄家可以选择发牌模式，手动拖动牌堆操作 |
| 交互式组牌 | 扇形手牌支持拖动换位、两张一组 |
| 隐藏信息 | 按玩家身份展示牌面，单机试玩支持轮流传递手机看牌 |
| 实时状态同步 | Socket.IO 推送房间和牌局状态 |
| 本地存档与恢复 | 服务端保存房间、手牌进度及游戏账单，同一浏览器可恢复座位 |
| 互动反馈 | 牌桌轻量动作反馈、桌单详情、PNG 导出 |
| 规则引擎 | 独立 TypeScript 模块，覆盖发牌、牌型、比较和牌局状态转换 |

## 技术架构

```mermaid
flowchart TD
    A["React / H5 客户端"] <--> B["Socket.IO 房间服务"]
    B --> C["服务端权威牌局状态"]
    A --> D["共享 TypeScript 规则和类型"]
    C --> D
    C --> E["本地房间存档"]
```

客户端负责呈现与发送操作，服务端负责洗牌、合法动作验证与状态转换。共享规则独立于 UI 与网络，可以用测试用例验证。

## 快速开始

准备 Git、Node.js（支持当前 Vite 版本，原开发环境为 Node.js 24）及 npm。

```bash
git clone https://github.com/apexcheng/waterfish-game.git
cd waterfish-game
npm ci
npm run dev
```

打开 `http://localhost:5173`。

建房后，同一局域网内的手机可扫描房间二维码，也可以访问开发终端显示的局域网地址，输入六位房间号加入。开发命令会同时启动 Vite 前端及 3001 端口的牌局服务，由 Vite 代理 Socket.IO 请求。

牌局服务只读取专用端口环境变量 `WATERFISH_PORT`（默认 3001），不使用通用 `PORT`。

## 体验方式

- 开局前选择自动发牌或庄家亲自发牌。手动发牌时，选择张数后将牌堆拖到座位。
- 组牌时直接拖动手牌换位；单机轮换试玩时，将手机交给屏幕点名的玩家，按住看牌，松手盖回。
- 点击自己的名字可以触发轻量牌桌互动；点座位上的杯数可查看游戏内的记账明细。
- 保存「本桌桌单」PNG 后，可以继续留在原桌。
- 联机房间保存在服务账号的数据目录，Windows 下默认为 `%LOCALAPPDATA%\\WaterfishGame\\rooms`。服务重启后可通过原浏览器恢复；单机试玩的进度留在当前页面。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| [client/](client/) | React 牌桌、交互及页面样式 |
| [server/](server/) | Socket.IO 服务端、房间管理及状态同步 |
| [shared/game/](shared/game/) | 独立规则引擎、游戏状态机和测试 |
| [shared/room/](shared/room/) | 联机协议与类型 |
| [docs/](docs/) | 游戏规则、产品需求及开发设计 |

## 开发与测试

```bash
npm test
npm run typecheck
npm run build
```

规则以 [游戏规则规格](docs/01-游戏规则规格.md) 为准。同点点数牌的花色决胜规则尚未确认，程序会明确拒绝该次结算，而非自行猜测规则。

当前是局域网试玩 MVP，不是生产级在线游戏平台；未提供正式公网运营、账号体系或支付功能。

欢迎 Star，也欢迎通过 [Issues](https://github.com/apexcheng/waterfish-game/issues) 讨论实时通信、游戏状态管理、UI 交互与规则实现。

## English keywords

Multiplayer Game · Card Game · React · TypeScript · Socket.IO · Web Game · H5 · Realtime Multiplayer · State Machine · Game Engine
