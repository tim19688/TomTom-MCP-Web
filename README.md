# TomTom Traffic AI (`TomTom-MCP-Web`)

自然語言路況與路徑分析網站，透過 **Google Gemini** 自動理解使用者提問，並同時串接兩套官方 TomTom MCP Server：
1. [**TomTom Traffic Analytics MCP**](https://github.com/tomtom-international/tomtom-traffic-analytics-mcp)（`@tomtom-org/tomtom-traffic-analytics-mcp`）— 即時車流、交通事件、MOVE Portal 區域歷史分析、路口監控與路線監控
2. [**TomTom Maps MCP**](https://github.com/tomtom-international/tomtom-maps-mcp)（`@tomtom-org/tomtom-mcp`）— 精準地名地理編碼、行政區邊界、POI 搜尋、反向地理編碼與即時路況路徑規劃

## 快速開始

```bash
npm install
cp .env.example .env
# 編輯 .env 填入 GEMINI_API_KEY、TOMTOM_API_KEY、TOMTOM_MOVE_PORTAL_KEY
npm start
```

啟動後於瀏覽器開啟 `http://localhost:3000`。

### 驗證雙 MCP 連線

```bash
npm run test:mcp
```

## 已串接的 14 項 TomTom MCP 工具

| MCP Server | 分類 | 工具名稱 | 所需金鑰 |
|---|---|---|---|
| **TomTom Maps MCP** | 地理編碼與搜尋 | `tomtom-locate-place`, `tomtom-discover-places`, `tomtom-reverse-geocode`, `tomtom-poi-categories` | `TOMTOM_API_KEY` |
| **TomTom Maps MCP** | 路徑規劃與事件 | `tomtom-plan-route`, `tomtom-get-traffic` | `TOMTOM_API_KEY` |
| **Traffic Analytics MCP** | 即時路況 | `tomtom-traffic-flow-segment`, `tomtom-traffic-incidents` | `TOMTOM_API_KEY` |
| **Traffic Analytics MCP** | 路口分析 | `tomtom-junction-search`, `tomtom-junction-live-data`, `tomtom-junction-archive` | `TOMTOM_MOVE_PORTAL_KEY` |
| **Traffic Analytics MCP** | 路線監控 | `tomtom-route-search`, `tomtom-route-monitoring-details` | `TOMTOM_MOVE_PORTAL_KEY` |
| **Traffic Analytics MCP** | 區域歷史分析 | `tomtom-area-analytics-stats` | `TOMTOM_MOVE_PORTAL_KEY` |
