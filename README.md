# 水鱼游戏

React + TypeScript + Socket.IO 的 Web / H5 多人牌桌 MVP。

## 本地运行

```bash
npm install
npm run dev
```

浏览器打开 `http://localhost:5173`。同一局域网内的手机可打开开发终端显示的 `http://<本机 IP>:5173`，通过六位房间号加入同一牌局。

`npm run dev` 会同时启动 Vite 前端和 3001 端口的牌局服务；浏览器请求由 Vite 代理到 Socket.IO 服务。牌局服务只读取专用环境变量 `WATERFISH_PORT`，默认 3001，不使用通用 `PORT`，避免被本机其他项目的端口环境变量干扰。

## 验证

```bash
npm test
npm run typecheck
npm run build
```

规则事实标准见 `docs/01-游戏规则规格.md`。同点点数牌的花色决胜规则尚未确认，程序会明确拒绝该次结算，不会自行猜测规则。
