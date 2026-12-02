# 游戏活动雷达

> 六款游戏的活动时间轴，一眼看清今天该做哪个、哪天结束喵 ᓚᘏᗢ

[![Deploy to Pages](https://github.com/AAAAyano206/game-activity-radar/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/AAAAyano206/game-activity-radar/actions/workflows/deploy.yml)
[![Fetch activities](https://github.com/AAAAyano206/game-activity-radar/actions/workflows/fetch.yml/badge.svg?branch=main)](https://github.com/AAAAyano206/game-activity-radar/actions/workflows/fetch.yml)

**线上地址**：<https://aaaayano206.github.io/game-activity-radar/>（手机浏览器也能打开）

**覆盖游戏**：原神 · 崩坏：星穹铁道 · 绝区零 · 明日方舟 · 明日方舟：终末地 · 鸣潮

## 它能干什么

- **横向时间轴**：每款游戏一条泳道，限时活动、卡池、版本更新各占一根横条，重叠的活动自动分层。
- **今天高亮**：竖线标记今天，进行中的活动有亮色描边。
- **今日待办**：右侧列出当前进行中的活动，按「快结束了」排序，附进度条和剩余时间。
- **筛选**：顶部芯片点一下就能隐藏/显示某款游戏。
- **结束提醒**：活动结束前 24 小时弹浏览器通知。
- **悬停详情**：奖励、玩法、起止时间、原公告链接。
- **自动抓取**：GitHub Actions 每 6 小时跑一次，把 6 款游戏的官方公告抓下来更新 JSON。

## 快速开始

```bash
npm install
npm run fetch   # 抓取最新数据，写入 public/data/activities.json
npm run dev     # 打开 http://localhost:5173
```

生产构建：

```bash
npm run build   # 输出到 dist/
npm run preview
```

## 数据来源

| 游戏 | 来源 | 方式 |
|------|------|------|
| 原神 | 米游社（[国服](https://www.miyoushe.com/ys/) / [HoYoLAB](https://www.hoyolab.com/)） | 官方公告接口（gids=2），帖子正文解析活动时间 |
| 崩坏：星穹铁道 | 米游社 / HoYoLAB | 官方公告接口（gids=6） |
| 绝区零 | 米游社 / HoYoLAB | 官方公告接口（gids=8） |
| 明日方舟 | [官网](https://ak.hypergryph.com/news) | Next.js 内嵌初始数据 + 详情页解析 |
| 明日方舟：终末地 | [官网](https://endfield.hypergryph.com/news) | 官方 bulletin JSON 接口 |
| 鸣潮 | [官网](https://mc.kurogame.com/news) | CDN 静态 JSON（ArticleMenu + 文章详情） |

> 数据仅供参考，一切以游戏内公告为准。某个源解析失败时会沿用上一次成功的数据，并在页面上标 `!`。
>
> 米游社在 GitHub Actions 的海外 runner 上偶尔整段连接超时，此时会自动回退到 HoYoLAB 的 `getNewsList` 公告接口（海外站，内容与国服基本同步）；鸣潮官网 CDN 同样偶尔连不上，失败时沿用旧数据。

## 已知限制

- 米游社三款游戏（原神 / 崩铁 / 绝区零）的公告正文格式五花八门，解析按「整体活动时间 > 活动时间 > 活动期间」的优先级猜；个别活动可能漏抓或起止时间偏几天，点活动条可以打开原公告核对。
- 卡池（banner）时间只有米游社、明日方舟的公告里带；鸣潮官网不公开卡池时间，所以鸣潮泳道里基本只有活动。
- 版本更新公告若只写了更新开始时间、没写维护结束时间，按 5 小时估算。
- 鸣潮官网 CDN 对海外访问不稳定（GitHub Actions 偶发 `Connect Timeout`），失败那轮会显示上一次抓到的数据，页面上标 `!`。

## 技术栈

- **抓取**：Node 24 + TypeScript + cheerio
- **前端**：Vite + React 19 + 自绘 SVG 甘特图（无图表库依赖）
- **数据**：静态 JSON（抓取器直接写入 `public/data/activities.json`）
- **定时**：GitHub Actions（每 6 小时）

## 目录结构

```
├── shared/types.ts              # 抓取器与前端共用的数据模型
├── scripts/
│   ├── fetch.ts                 # 抓取入口，合并 6 个源并写数据
│   ├── lib/                     # HTTP、日期解析、文本清洗
│   └── sources/                 # 6 个游戏各自的 adapter
├── public/data/activities.json  # 前端读取的数据文件（定时任务更新）
└── src/                         # React 前端
```

## 部署

- `Deploy to GitHub Pages`：推送到 `main` 时构建并发布到 GitHub Pages（Settings → Pages → Source 已设为 GitHub Actions）。
- `Fetch activities`：每 6 小时（UTC 0/6/12/18 点）抓取一次，提交数据后自动重新构建部署；也可以手动触发。

> 提醒功能依赖浏览器 Notification API，页面打开时才会触发。
