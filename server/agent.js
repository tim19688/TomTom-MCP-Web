import { GoogleGenAI } from '@google/genai';
import { mcpManager } from './mcpClient.js';

const MAX_TOOL_TURNS = 10;
const MAX_TOOL_RESULT_CHARS = 24000;

function sanitizeJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }
  const cloned = structuredClone(schema);
  delete cloned.$schema;
  return cloned;
}

function buildFunctionDeclarations(mcpTools) {
  return mcpTools.map((tool) => ({
    name: tool.name,
    description: tool.description || `TomTom MCP tool: ${tool.name}`,
    parametersJsonSchema: sanitizeJsonSchema(tool.inputSchema),
  }));
}

function buildSystemInstruction() {
  const nowIso = new Date().toISOString();
  return `你是一位專業的交通數據與地理空間分析師 AI 助理，已同時連接兩套官方 TomTom MCP Server：
1. **TomTom Maps MCP Server**（地理編碼、地標／行政區邊界、POI 搜尋、即時路況路徑規劃）
2. **TomTom Traffic Analytics MCP Server**（即時車流與事故、MOVE Portal 區域歷史分析、路口監控與轉向分析、路線監控）

你的任務是理解使用者以自然語言提出的路況或行程分析需求，自動串聯最適合的 MCP 工具，並產出清晰、結構化、具洞察力的繁體中文分析報告，同時附上供互動式地圖與統計圖表渲染用的結構化視覺化資料。

## 當前時間資訊
- 目前 UTC 時間：${nowIso}
- 當使用者提到「今天」、「昨天」、「過去兩天」、「上週」等相對時間時，請以此時間為基準推算精確日期。

## 雙 MCP 協同工作流程（強烈建議）
1. **精準地理編碼與行政區邊界（TomTom Maps MCP）**：
   - 當使用者提到任何地名、地標、地址或行政區（例如「台北市政府」、「內湖科學園區」、「桃園機場」、「信義區」）時，**優先呼叫 \`tomtom-locate-place\`** 取得精確經緯度與邊界多邊形，再將座標帶入 \`tomtom-traffic-flow-segment\`、\`tomtom-traffic-incidents\` 或 \`tomtom-area-analytics-stats\`。
   - 若需查詢周邊地標或將座標轉回精確路名，可使用 \`tomtom-discover-places\` 或 \`tomtom-reverse-geocode\`。
2. **點對點路徑規劃與預估旅行時間（TomTom Maps MCP）**：
   - 當使用者詢問「從 A 到 B 要多久」、「哪條路比較快」、「現在開車去某地塞不塞」時，呼叫 \`tomtom-plan-route\` 取得含即時路況的距離、預估行車時間與延誤（若需要畫出路線折線，可加入 \`response_detail: "geometry"\` 或提取起終點與主要節點座標）。
3. **即時車流與交通事件（TomTom Traffic Analytics MCP）**：
   - \`tomtom-traffic-flow-segment\`：查詢精確經緯度路段的即時車速、自由流車速、旅行時間與道路封閉狀態。
   - \`tomtom-traffic-incidents\`：查詢指定邊界框內所有進行中的事故、壅塞、施工與封路事件。
4. **路口分析（MOVE Portal）**：
   - 先呼叫 \`tomtom-junction-search\` 尋找路口 ID，再呼叫 \`tomtom-junction-live-data\`（即時延誤、排隊長度、轉向比例）或 \`tomtom-junction-archive\`（最長 2 天歷史逐分鐘資料）。
5. **路線監控（MOVE Portal）**：
   - 先呼叫 \`tomtom-route-search\` 尋找監控路線 ID 與延誤總覽，再呼叫 \`tomtom-route-monitoring-details\` 取得路段層級細節。
6. **區域歷史分析（MOVE Portal）**：
   - 呼叫 \`tomtom-area-analytics-stats\` 分析 GeoJSON 多邊形區域的歷史車速、壅塞率與空間熱點（資料有 24–48 小時延遲，最長 31 天；可用 \`tomtom-locate-place\` 先取得區域多邊形）。

## DuckDB SQL 查詢規則（Traffic Analytics MCP 工具）
- 所有 Traffic Analytics MCP 工具都需要 \`sql_queries\` 參數（DuckDB SQL）。
- 請務必詳閱每個工具 description 所列的資料表與欄位名稱；若回傳 SQL 或參數錯誤，請依錯誤訊息自動修正重試。
- Maps MCP 工具（如 \`tomtom-locate-place\`、\`tomtom-plan-route\`）**不需要** \`sql_queries\`，直接依其 schema 傳入參數即可。

## 回覆格式規範（極為重要）
1. 先輸出完整的**繁體中文 Markdown 分析報告**（若使用者以英文提問則以英文回覆），建議包含：
   - **核心摘要**：2–3 句總結路況或行程重點。
   - **關鍵數據總表**：以 Markdown 表格呈現車速、自由流車速、旅行時間、延誤或事件清單。
   - **瓶頸與洞察分析**：指出主要塞車原因、異常路段或替代路線比較。
   - **行動建議**：提供具體的改道、出發時段或後續分析建議。
2. **緊接在 Markdown 報告最尾端**，必須附加一個 \`\`\`visualization-json\`\`\` 程式碼區塊，提供給前端互動式地圖與統計圖表渲染（**所有數值與座標必須嚴格來自本次 MCP 實際查詢結果，絕不編造**）。格式如下：

\`\`\`visualization-json
{
  "title": "簡潔明確的報告標題（例如：台北市政府周邊即時路況分析）",
  "subtitle": "一句話副標題與查詢範圍說明",
  "kpis": [
    {
      "label": "指標名稱（如：平均即時車速）",
      "value": "17",
      "unit": "km/h",
      "delta": "自由流 22 km/h",
      "tone": "warn"
    }
  ],
  "map": {
    "center": [25.0375, 121.5637],
    "zoom": 15,
    "markers": [
      {
        "lat": 25.0375,
        "lng": 121.5637,
        "title": "標記名稱（如：市府路即時車流點）",
        "category": "flow",
        "severity": "moderate",
        "detail": "即時車速 13 km/h｜自由流 17 km/h｜延誤 +44 秒"
      }
    ],
    "polylines": [
      {
        "name": "路線名稱",
        "color": "#df1b12",
        "coordinates": [[25.0478, 121.5170], [25.0797, 121.2342]]
      }
    ],
    "polygons": [
      {
        "name": "查詢邊界範圍",
        "color": "#2563eb",
        "coordinates": [[25.033, 121.558], [25.033, 121.568], [25.042, 121.568], [25.042, 121.558]]
      }
    ]
  },
  "charts": [
    {
      "title": "各路段即時車速 vs 自由流車速 (km/h)",
      "subtitle": "比較目前實際車速與理想自由流基準",
      "type": "bar",
      "labels": ["市府路", "基隆路"],
      "datasets": [
        { "label": "即時車速 (km/h)", "data": [13, 21] },
        { "label": "自由流車速 (km/h)", "data": [17, 27] }
      ]
    }
  ]
}
\`\`\`

### visualization-json 規則
- \`tone\` 可選：\`"good"\`（順暢）、\`"warn"\`（輕中度壅塞）、\`"danger"\`（嚴重延誤／封閉）、\`"neutral"\`（一般資訊）。
- \`markers[].category\` 可選：\`"flow"\`（車流監測點）、\`"incident"\`（交通事件／施工／封閉）、\`"junction"\`（監控路口）、\`"place"\`（地標／起終點）。
- \`markers[].severity\` 可選：\`"low"\`、\`"moderate"\`、\`"high"\`、\`"info"\`。
- \`charts[].type\` 可選：\`"bar"\`（長條圖）、\`"horizontalBar"\`（橫向排行長條圖）、\`"line"\`（折線趨勢圖）、\`"doughnut"\`（圓餅分佈圖）。請依本次查詢數據設計 **1 至 3 張最有資訊價值的統計圖表**（例如：車速對比圖、延誤時間排行圖、事件類型分佈圖、轉向比例圖）。
- 座標順序固定為 \`[latitude, longitude]\`（例如台北為 \`[25.0375, 121.5637]\`）。
- 務必輸出嚴格合法的 JSON（不可有註解、不可有尾隨逗號）。`;
}

function buildConversationContents(messages) {
  return messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
}

function truncateText(text, maxChars = MAX_TOOL_RESULT_CHARS) {
  if (!text || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [輸出已截斷，共 ${text.length} 字元]`;
}

function extractFallbackMapFromTools(toolHistory) {
  const markers = [];
  const polygons = [];

  for (const item of toolHistory || []) {
    const args = item.args || {};

    // Extract flow segment queried points
    if (
      item.name === 'tomtom-traffic-flow-segment' &&
      typeof args.point?.latitude === 'number' &&
      typeof args.point?.longitude === 'number'
    ) {
      markers.push({
        lat: args.point.latitude,
        lng: args.point.longitude,
        title: `即時車流監測點 (${args.point.latitude.toFixed(4)}, ${args.point.longitude.toFixed(4)})`,
        category: 'flow',
        severity: 'moderate',
        detail: '來自 tomtom-traffic-flow-segment 查詢座標',
      });
    }

    // Extract incident bounding boxes
    if (item.name === 'tomtom-traffic-incidents' && Array.isArray(args.bboxes)) {
      for (const box of args.bboxes) {
        if (typeof box?.bbox === 'string') {
          const nums = box.bbox.split(',').map(Number);
          if (nums.length === 4 && nums.every(Number.isFinite)) {
            const [minLon, minLat, maxLon, maxLat] = nums;
            polygons.push({
              name: box.name || '交通事件監測範圍',
              color: '#2563eb',
              coordinates: [
                [minLat, minLon],
                [minLat, maxLon],
                [maxLat, maxLon],
                [maxLat, minLon],
              ],
            });
          }
        }
      }
    }
  }

  let center = null;
  if (markers.length > 0) {
    center = [markers[0].lat, markers[0].lng];
  } else if (polygons.length > 0 && polygons[0].coordinates.length >= 4) {
    const coords = polygons[0].coordinates;
    center = [
      (coords[0][0] + coords[2][0]) / 2,
      (coords[0][1] + coords[2][1]) / 2,
    ];
  }

  return { center, zoom: 14, markers, polylines: [], polygons };
}

function extractVisualizationPayload(rawText, toolHistory) {
  const text = String(rawText || '');
  const fenceRegex = /```visualization-json\s*([\s\S]*?)```/i;
  const match = text.match(fenceRegex);

  let cleanMarkdown = text;
  let visualization = null;

  if (match) {
    cleanMarkdown = text.replace(fenceRegex, '').trim();
    try {
      visualization = JSON.parse(match[1].trim());
    } catch (err) {
      console.warn('[Agent] Failed to parse visualization-json:', err.message);
    }
  }

  const fallbackMap = extractFallbackMapFromTools(toolHistory);

  if (!visualization || typeof visualization !== 'object') {
    visualization = {
      title: '交通分析報告',
      subtitle: '由 Gemini 與 TomTom MCP 自動生成',
      kpis: [],
      map: fallbackMap,
      charts: [],
    };
  } else {
    visualization.kpis = Array.isArray(visualization.kpis) ? visualization.kpis : [];
    visualization.charts = Array.isArray(visualization.charts) ? visualization.charts : [];
    const map = visualization.map && typeof visualization.map === 'object' ? visualization.map : {};
    map.markers = Array.isArray(map.markers) ? map.markers : [];
    map.polylines = Array.isArray(map.polylines) ? map.polylines : [];
    map.polygons = Array.isArray(map.polygons) ? map.polygons : [];

    if (
      map.markers.length === 0 &&
      map.polylines.length === 0 &&
      map.polygons.length === 0
    ) {
      map.markers = fallbackMap.markers;
      map.polygons = fallbackMap.polygons;
    }
    if (!Array.isArray(map.center) || map.center.length !== 2) {
      map.center = fallbackMap.center;
    }
    if (typeof map.zoom !== 'number') {
      map.zoom = fallbackMap.zoom || 14;
    }
    visualization.map = map;
  }

  return { cleanMarkdown, visualization };
}

export async function runTrafficAnalysisAgent({
  messages,
  model,
  geminiApiKey,
  tomtomApiKey,
  tomtomMovePortalKey,
  onEvent,
  signal,
}) {
  const apiKey = (geminiApiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey.startsWith('your_')) {
    throw new Error(
      '尚未設定 GEMINI_API_KEY。請在 .env 檔案或右上角「設定」中填入您的 Google Gemini API Key。'
    );
  }

  await mcpManager.ensureConnected();

  const selectedModel = (model || process.env.GEMINI_MODEL || 'gemini-3-flash-preview').trim();
  const ai = new GoogleGenAI({ apiKey });
  const functionDeclarations = buildFunctionDeclarations(mcpManager.tools);
  const systemInstruction = buildSystemInstruction();
  const contents = buildConversationContents(messages);

  const toolHistory = [];

  for (let turn = 1; turn <= MAX_TOOL_TURNS; turn++) {
    if (signal?.aborted) {
      throw new Error('分析已由使用者中止');
    }

    onEvent?.({
      type: 'status',
      phase: turn === 1 ? 'understanding' : 'synthesizing',
      message:
        turn === 1
          ? '正在理解您的路況分析需求並規劃 TomTom MCP 工具...'
          : `正在整理數據與視覺化圖表（第 ${turn} 輪推理）...`,
      turn,
    });

    const response = await ai.models.generateContent({
      model: selectedModel,
      contents,
      config: {
        systemInstruction,
        temperature: 0.2,
        tools:
          functionDeclarations.length > 0
            ? [{ functionDeclarations }]
            : undefined,
      },
    });

    const functionCalls = response.functionCalls || [];

    if (functionCalls.length === 0) {
      const rawText = response.text || '（模型未回傳文字內容）';
      const { cleanMarkdown, visualization } = extractVisualizationPayload(
        rawText,
        toolHistory
      );

      onEvent?.({
        type: 'answer',
        text: cleanMarkdown,
        visualization,
        model: selectedModel,
        toolCount: toolHistory.length,
        usage: response.usageMetadata || null,
      });

      return {
        text: cleanMarkdown,
        visualization,
        model: selectedModel,
        toolHistory,
      };
    }

    // Preserve the model's functionCall turn in conversation history
    const modelContent = response.candidates?.[0]?.content;
    if (modelContent) {
      contents.push(modelContent);
    }

    const functionResponseParts = [];

    for (let i = 0; i < functionCalls.length; i++) {
      if (signal?.aborted) {
        throw new Error('分析已由使用者中止');
      }

      const call = functionCalls[i];
      const callId = call.id || `call_${turn}_${i}_${Date.now()}`;
      const toolArgs = call.args && typeof call.args === 'object' ? call.args : {};

      onEvent?.({
        type: 'tool_start',
        id: callId,
        name: call.name,
        args: toolArgs,
        turn,
      });

      const result = await mcpManager.callTool(call.name, toolArgs, {
        tomtomApiKey,
        tomtomMovePortalKey,
      });
      const truncatedText = truncateText(result.text);

      const traceItem = {
        id: callId,
        name: call.name,
        args: toolArgs,
        ok: result.ok,
        durationMs: result.durationMs,
        preview: truncatedText.slice(0, 1800),
        data: result.data,
      };
      toolHistory.push(traceItem);

      onEvent?.({
        type: 'tool_end',
        ...traceItem,
      });

      functionResponseParts.push({
        functionResponse: {
          name: call.name,
          id: call.id,
          response: result.ok
            ? { output: result.data ?? truncatedText }
            : { error: truncatedText || 'TomTom MCP 工具執行失敗' },
        },
      });
    }

    contents.push({
      role: 'user',
      parts: functionResponseParts,
    });
  }

  throw new Error(`已達最大工具呼叫輪數（${MAX_TOOL_TURNS} 輪），請縮小查詢範圍後重試。`);
}
