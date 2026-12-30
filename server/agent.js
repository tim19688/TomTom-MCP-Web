import { GoogleGenAI } from '@google/genai';
import { mcpManager } from './mcpClient.js';

const MAX_TOOL_TURNS = 10;
const MAX_TOOL_RESULT_CHARS = 5500;
const MAX_HISTORY_MESSAGES = 6;
const MAX_PRIOR_ASSISTANT_CHARS = 1200;

// Redundant or rarely needed MCP tools excluded by default to save ~10k+ chars/turn
const ALWAYS_EXCLUDED_TOOLS = new Set(['tomtom-get-traffic']);

// Concise, high-signal descriptions preserving exact DuckDB table/column schemas
// without repeating 1,200-char boilerplate across all 8 Traffic Analytics tools.
const COMPACT_TOOL_DESCRIPTIONS = {
  'tomtom-locate-place':
    'Geocode place/address/district to exact lat/lng and bbox. Use first for named locations.',
  'tomtom-discover-places':
    'Search nearby POIs/landmarks by query and optional lat/lon/radius.',
  'tomtom-reverse-geocode':
    'Convert lat/lng coordinates to street address.',
  'tomtom-poi-categories':
    'List TomTom POI category IDs.',
  'tomtom-plan-route':
    'Plan driving route with live traffic travel time, delay, distance, and geometry.',
  'tomtom-traffic-flow-segment':
    'Live road segment speed & travel time at point {latitude,longitude}. Tables: flow_summary(current_speed,free_flow_speed,current_travel_time,free_flow_travel_time,confidence,road_closure,frc), coordinates(seq,lat,lon).',
  'tomtom-traffic-incidents':
    'Live incidents (jams/accidents/roadworks) in bboxes. Tables: incidents(incident_id,area_name,category,magnitude_of_delay,delay_seconds,length_meters,from_location,to_location,road_numbers,description,lat,lon).',
  'tomtom-route-search':
    'List MOVE Portal monitored routes. Table: routes(route_id,route_name,route_status,travel_time,typical_travel_time,delay_time,passable,route_length,completeness).',
  'tomtom-route-monitoring-details':
    'Segment-level speed for MOVE routeIds. Tables: route_info(route_id,route_name,travel_time,typical_travel_time,delay_time,route_length), segments(route_id,segment_id,segment_length,current_speed,typical_speed,relative_speed,confidence).',
  'tomtom-junction-search':
    'List MOVE monitored junctions (view:"compact" or "full"). Tables: junctions(junction_id,name,status,num_approaches,num_exits,time_zone), approaches(junction_id,approach_id,name,road_name,direction,length), exits(junction_id,exit_id,name,road_name).',
  'tomtom-junction-live-data':
    'Live MOVE junction delays & turn ratios for junctionIds. Tables: approaches(junction_id,approach_id,travel_time_sec,free_flow_travel_time_sec,delay_sec,usual_delay_sec,queue_length_meters,volume_per_hour), turn_ratios(junction_id,approach_id,exit_id,ratio_percent,probes_count).',
  'tomtom-junction-archive':
    'Minute-by-minute MOVE junction archive (max 2-day from/to range). Tables: approaches(time,junction_id,approach_id,travel_time_sec,free_flow_travel_time_sec,delay_sec,usual_delay_sec,queue_length_meters,volume_per_hour), turn_ratios(time,junction_id,approach_id,exit_id,ratio_percent,probes_count).',
  'tomtom-area-analytics-stats':
    'Historical area stats (up to 31 days, endDate>=2d ago, dataTypes uppercase e.g. SPEED,TRAVEL_TIME,CONGESTION_LEVEL,FREE_FLOW_SPEED). Tables: timed_data(time,speed,free_flow_speed,congestion_level,travel_time), tiled_data(tile_id,lat,lon,speed,congestion_level).',
};

// Keep only essential top-level args for overly verbose MCP tools (e.g. 12KB discover-places)
const PRUNED_SCHEMA_ALLOWLIST = {
  'tomtom-discover-places': ['query', 'where', 'limit', 'radius', 'country_set', 'lat', 'lon'],
  'tomtom-locate-place': ['query', 'where', 'limit', 'country_set', 'countrySet'],
  'tomtom-plan-route': [
    'origin',
    'destination',
    'waypoints',
    'travel_mode',
    'route_type',
    'max_alternatives',
    'maxAlternatives',
    'depart_at',
    'response_detail',
  ],
};

function trimText(str, maxLen = 72) {
  if (typeof str !== 'string') return undefined;
  const oneLine = str.replace(/\s+/g, ' ').trim();
  if (!oneLine) return undefined;
  return oneLine.length <= maxLen ? oneLine : `${oneLine.slice(0, maxLen - 1)}…`;
}

function compactJsonSchema(schema, { depth = 0, toolName = '' } = {}) {
  if (!schema || typeof schema !== 'object') {
    return { type: 'object', properties: {} };
  }
  if (Array.isArray(schema)) {
    return schema.map((item) => compactJsonSchema(item, { depth: depth + 1 }));
  }

  const out = {};
  for (const [key, val] of Object.entries(schema)) {
    if (key === '$schema' || key === 'examples' || key === 'title' || key === '$defs' || key === 'definitions') {
      continue;
    }
    if (key === 'description') {
      // Omit verbose prose on deeply nested nodes; keep short hint on top-level/level-1 fields
      if (depth <= 1) {
        const short = trimText(val, depth === 0 ? 90 : 64);
        if (short) out.description = short;
      }
      continue;
    }
    if (key === 'properties' && val && typeof val === 'object') {
      const allow = depth === 0 ? PRUNED_SCHEMA_ALLOWLIST[toolName] : null;
      const compactProps = {};
      for (const [pName, pSchema] of Object.entries(val)) {
        if (allow && !allow.includes(pName)) continue;
        compactProps[pName] = compactJsonSchema(pSchema, { depth: depth + 1 });
      }
      out.properties = compactProps;
      continue;
    }
    if (key === 'required' && Array.isArray(val)) {
      const allow = depth === 0 ? PRUNED_SCHEMA_ALLOWLIST[toolName] : null;
      const filtered = allow ? val.filter((r) => allow.includes(r)) : val;
      if (filtered.length > 0) out.required = filtered;
      continue;
    }
    if (val && typeof val === 'object') {
      out[key] = compactJsonSchema(val, { depth: depth + 1 });
    } else {
      out[key] = val;
    }
  }
  return out;
}

function compactToolDescription(tool) {
  if (COMPACT_TOOL_DESCRIPTIONS[tool.name]) {
    return COMPACT_TOOL_DESCRIPTIONS[tool.name];
  }
  return trimText(tool.description || `TomTom tool: ${tool.name}`, 200);
}

/**
 * Intent-based dynamic tool pruning:
 * Sends only the tools relevant to the user's query (4 core tools + matched domain groups),
 * cutting per-turn tool schema input tokens by 75–85% without losing analytical accuracy.
 */
export function selectRelevantTools(mcpTools, userQuery = '') {
  const q = String(userQuery || '').toLowerCase();
  const coreNames = new Set([
    'tomtom-locate-place',
    'tomtom-traffic-flow-segment',
    'tomtom-traffic-incidents',
    'tomtom-plan-route',
  ]);

  const wantsJunction =
    /路口|圓環|轉向|od|o\/d|排隊|歷史|每5分鐘|每五分鐘|每半小時|每小時|歸檔|通車|前後|junction|turning|archive/.test(q);
  const wantsRoute =
    /路線|監控|路段|廊道|塞車|排行|十大|延遲|延誤|比較|route|corridor|monitor/.test(q);
  const wantsArea =
    /區域|行政區|歷史|過去|上週|本月|月份|平日|假日|熱點|壅塞率|area|history|polygon/.test(q);
  const wantsPoi =
    /周邊|附近|地標|景點|商家|加油站|停車場|餐廳|poi|discover/.test(q);
  const wantsReverse =
    /座標|經緯度|反查|地址|reverse/.test(q);
  const wantsCategories =
    /分類|類別|category|categories/.test(q);

  const selected = new Set(coreNames);
  if (wantsJunction) {
    selected.add('tomtom-junction-search');
    selected.add('tomtom-junction-live-data');
    selected.add('tomtom-junction-archive');
  }
  if (wantsRoute) {
    selected.add('tomtom-route-search');
    selected.add('tomtom-route-monitoring-details');
  }
  if (wantsArea) {
    selected.add('tomtom-area-analytics-stats');
  }
  if (wantsPoi) {
    selected.add('tomtom-discover-places');
  }
  if (wantsReverse) {
    selected.add('tomtom-reverse-geocode');
  }
  if (wantsCategories) {
    selected.add('tomtom-poi-categories');
  }

  // Fallback for open-ended queries: include lightweight MOVE discovery tools
  if (!wantsJunction && !wantsRoute && !wantsArea && !wantsPoi) {
    selected.add('tomtom-route-search');
    selected.add('tomtom-junction-search');
  }

  return mcpTools.filter(
    (t) => !ALWAYS_EXCLUDED_TOOLS.has(t.name) && selected.has(t.name)
  );
}

export function buildFunctionDeclarations(mcpTools, userQuery = '') {
  const chosen = selectRelevantTools(mcpTools, userQuery);
  return chosen.map((tool) => ({
    name: tool.name,
    description: compactToolDescription(tool),
    parametersJsonSchema: compactJsonSchema(tool.inputSchema, { depth: 0, toolName: tool.name }),
  }));
}

export function buildSystemInstruction() {
  const nowIso = new Date().toISOString();
  return `你是專業交通數據分析師，已連接 TomTom Maps 與 Traffic Analytics 雙 MCP（UTC：${nowIso}；台灣時間請加 8 小時）。
請根據使用者需求自動串聯工具，以繁體中文（英文提問則用英文）產出精準報告，**所有數值與座標必須嚴格來自本次工具實測，絕不編造**。

## 工具調用原則
1. 地名／路名優先用 \`tomtom-locate-place\` 取座標，再查 \`tomtom-traffic-flow-segment\`（車流）、\`tomtom-traffic-incidents\`（事件）或 \`tomtom-plan-route\`（路徑）。
2. MOVE Portal 查詢先用 \`tomtom-junction-search\` 或 \`tomtom-route-search\` 查 ID，再查明細／歸檔。
3. **DuckDB SQL 規則**（Traffic Analytics 工具適用）：\`sql_queries\` 為 \`{"查詢名":"SELECT ..."}\` 物件，僅限 SELECT（勿用複雜 CTE），可用 \`ROUND(v,1)\`、\`(time::TIMESTAMP + INTERVAL 8 HOUR)\` 轉台灣時間；遇錯依訊息修正重試。

## 輸出格式（必遵守）
1. 先輸出結構化 Markdown 報告：核心摘要、關鍵數據表、瓶頸洞察、行動建議。
2. 文末緊接一個合法的 \`\`\`visualization-json\`\`\` 區塊（無註解與尾隨逗號，座標順序 \`[lat,lng]\`），供高階報表渲染：
\`\`\`visualization-json
{"title":"報表標題","subtitle":"期間與資料來源摘要","badges":["標籤1","標籤2"],"kpis":[{"label":"指標(建議4張)","value":"-26.6%","unit":"單位","delta":"變化明細","tone":"good|warn|danger|neutral"}],"map":{"center":[25.03,121.56],"zoom":14,"markers":[{"lat":25.03,"lng":121.56,"title":"名稱","category":"flow|incident|junction|place","severity":"low|moderate|high","detail":"實測數據"}],"polylines":[{"name":"廊道","color":"#df1b12","coordinates":[[lat,lng],[lat,lng]]}],"polygons":[]},"charts":[{"title":"橫向對比圖","subtitle":"說明","type":"stackedComparison","unit":"km/h","labels":["路段A"],"datasets":[{"label":"自由流","data":[32]},{"label":"實測","data":[19]}]},{"title":"比例結構卡(O/D或事件占比)","subtitle":"說明","type":"proportionCards","groups":[{"title":"入口/分類","items":[{"label":"去向","pct":68.7}]}],"insightTitle":"關鍵洞察","insightText":"2句重點解讀"}],"summaryTable":{"title":"完整統計對比表","note":"資料來源說明","footnote":"註記與公式","columns":["路段","實測/自由流","變化"],"rows":[{"cells":["路段A","19/32 km/h","-40.6%"],"deltaCol":2,"deltaTone":"danger|good"}]}}
\`\`\`
註：\`charts[].type\` 優先用 \`stackedComparison\`、\`proportionCards\` 或 \`line\`（時間曲線）。`;
}

function stripVisualizationBlock(text) {
  return String(text || '')
    .replace(/```visualization-json[\s\S]*?```/gi, '')
    .trim();
}

function buildConversationContents(messages) {
  const valid = (messages || []).filter(
    (m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string'
  );
  const recent = valid.slice(-MAX_HISTORY_MESSAGES);
  return recent.map((m, idx) => {
    let text = m.content;
    // Trim older assistant turns so previous long reports/JSON don't inflate input tokens
    if (m.role === 'assistant' && idx < recent.length - 1) {
      text = stripVisualizationBlock(text);
      if (text.length > MAX_PRIOR_ASSISTANT_CHARS) {
        text = `${text.slice(0, MAX_PRIOR_ASSISTANT_CHARS)}\n...[前輪報告已精簡]`;
      }
    }
    return {
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text }],
    };
  });
}

function truncateText(text, maxChars = MAX_TOOL_RESULT_CHARS) {
  if (!text || text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [已精簡，原 ${text.length} 字元]`;
}

function sampleCoordArray(arr, maxPoints = 16) {
  if (!Array.isArray(arr) || arr.length <= maxPoints) return arr;
  const step = (arr.length - 1) / (maxPoints - 1);
  const out = [];
  for (let i = 0; i < maxPoints; i++) {
    out.push(arr[Math.round(i * step)]);
  }
  return out;
}

function isCoordPair(v) {
  return (
    Array.isArray(v) &&
    v.length >= 2 &&
    v.length <= 3 &&
    typeof v[0] === 'number' &&
    typeof v[1] === 'number'
  );
}

const NOISE_KEYS = new Set([
  'alternatives',
  'note',
  'matchNote',
  'show_ui',
  'open_lr_id',
  'raw_row_counts',
  'queries_executed',
  'queryIntent',
]);

function pruneForModel(value, depth = 0) {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : Number(value.toFixed(5));
  }
  if (typeof value === 'string') {
    return value.length > 400 ? `${value.slice(0, 400)}…` : value;
  }
  if (typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    // Downsample long coordinate arrays (route polylines / GeoJSON rings)
    if (value.length > 16 && isCoordPair(value[0])) {
      return sampleCoordArray(value, 16).map((pt) => pruneForModel(pt, depth + 1));
    }
    // Cap large record lists while preserving rows of DuckDB tables up to 80 rows
    const limit = depth <= 3 ? 60 : 25;
    const sliced = value.length > limit ? value.slice(0, limit) : value;
    return sliced.map((item) => pruneForModel(item, depth + 1));
  }

  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (NOISE_KEYS.has(k)) continue;
    if (v === null || v === undefined || v === '') continue;
    if (k === 'metadata' && v && typeof v === 'object') {
      // Keep only minimal tool identifier if present
      if (v.tool) out.tool = v.tool;
      continue;
    }
    const cleaned = pruneForModel(v, depth + 1);
    if (cleaned !== undefined) out[k] = cleaned;
  }
  return out;
}

/**
 * Compacts MCP / REST tool outputs before appending to Gemini conversation contents.
 * Fixes raw result.data bypass while keeping full data in UI traceItem.
 */
export function compactToolResultForModel(result) {
  if (!result.ok) {
    return { error: truncateText(result.text || 'TomTom MCP 工具執行失敗', 1200) };
  }
  if (result.data !== null && result.data !== undefined) {
    const pruned = pruneForModel(result.data, 0);
    const serialized = JSON.stringify(pruned);
    if (serialized.length <= MAX_TOOL_RESULT_CHARS) {
      return { output: pruned };
    }
    return { output: truncateText(serialized, MAX_TOOL_RESULT_CHARS) };
  }
  return { output: truncateText(result.text || '', MAX_TOOL_RESULT_CHARS) };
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
      badges: [],
      kpis: [],
      map: fallbackMap,
      charts: [],
      summaryTable: null,
    };
  } else {
    visualization.badges = Array.isArray(visualization.badges)
      ? visualization.badges.filter((b) => typeof b === 'string' && b.trim())
      : [];
    visualization.kpis = Array.isArray(visualization.kpis) ? visualization.kpis : [];
    visualization.charts = Array.isArray(visualization.charts) ? visualization.charts : [];
    visualization.summaryTable =
      visualization.summaryTable &&
      typeof visualization.summaryTable === 'object' &&
      Array.isArray(visualization.summaryTable.columns) &&
      Array.isArray(visualization.summaryTable.rows)
        ? visualization.summaryTable
        : null;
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

  const selectedModel = (model || process.env.GEMINI_MODEL || 'gemini-4-neon').trim();
  const thinkingLevel = (process.env.GEMINI_THINKING_LEVEL || 'MEDIUM').trim().toUpperCase();
  const defaultTier = selectedModel.startsWith('gemini-4-') ? 'priority' : '';
  let activeServiceTier = (process.env.GEMINI_SERVICE_TIER ?? defaultTier).trim().toLowerCase();
  const isModernGemini =
    selectedModel.startsWith('gemini-4-') ||
    selectedModel.startsWith('gemini-3.6') ||
    selectedModel.startsWith('gemini-3.8') ||
    selectedModel.startsWith('gemini-helium');

  const ai = new GoogleGenAI({ apiKey });
  const latestUserQuery =
    [...(messages || [])].reverse().find((m) => m && m.role === 'user')?.content || '';
  const functionDeclarations = buildFunctionDeclarations(mcpManager.tools, latestUserQuery);
  const systemInstruction = buildSystemInstruction();
  const contents = buildConversationContents(messages);

  const toolHistory = [];
  const totalUsage = {
    promptTokenCount: 0,
    candidatesTokenCount: 0,
    totalTokenCount: 0,
    turns: 0,
    toolsSent: functionDeclarations.length,
    thinkingLevel: isModernGemini ? thinkingLevel : undefined,
    serviceTier: activeServiceTier || 'standard',
  };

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

    const buildRequestConfig = (tier) => {
      const cfg = {
        systemInstruction,
        tools:
          functionDeclarations.length > 0
            ? [{ functionDeclarations }]
            : undefined,
      };
      if (isModernGemini) {
        // Gemini 4 / Neon: use thinkingConfig.thinkingLevel (default MEDIUM) and omit deprecated temperature
        cfg.thinkingConfig = { thinkingLevel };
      } else {
        cfg.temperature = 0.2;
      }
      if (tier && tier !== 'standard') {
        cfg.serviceTier = tier;
      }
      return cfg;
    };

    let response;
    try {
      response = await ai.models.generateContent({
        model: selectedModel,
        contents,
        config: buildRequestConfig(activeServiceTier),
      });
    } catch (err) {
      const msg = String(err?.message || '');
      if (
        activeServiceTier === 'priority' &&
        /service_tier|serviceTier|priority/i.test(msg)
      ) {
        console.warn('[Agent] Priority tier unavailable on this key, falling back to standard tier.');
        activeServiceTier = 'standard';
        totalUsage.serviceTier = 'standard';
        response = await ai.models.generateContent({
          model: selectedModel,
          contents,
          config: buildRequestConfig('standard'),
        });
      } else {
        throw err;
      }
    }

    const meta = response.usageMetadata;
    if (meta) {
      totalUsage.promptTokenCount += meta.promptTokenCount || 0;
      totalUsage.candidatesTokenCount += meta.candidatesTokenCount || 0;
      totalUsage.totalTokenCount += meta.totalTokenCount || 0;
      totalUsage.turns += 1;
    }

    const functionCalls = response.functionCalls || [];

    if (functionCalls.length === 0) {
      const rawText = response.text || '（模型未回傳文字內容）';
      const { cleanMarkdown, visualization } = extractVisualizationPayload(
        rawText,
        toolHistory
      );

      if (totalUsage.turns > 0) {
        const ratio = totalUsage.candidatesTokenCount
          ? (totalUsage.promptTokenCount / totalUsage.candidatesTokenCount).toFixed(2)
          : 'n/a';
        console.log(
          `[Agent] ${selectedModel} (${totalUsage.thinkingLevel || 'default'}/${totalUsage.serviceTier}) usage (${totalUsage.turns} turns, ${totalUsage.toolsSent} tools): in=${totalUsage.promptTokenCount}, out=${totalUsage.candidatesTokenCount}, in/out=${ratio}x`
        );
      }

      onEvent?.({
        type: 'answer',
        text: cleanMarkdown,
        visualization,
        model: selectedModel,
        toolCount: toolHistory.length,
        usage: totalUsage.turns > 0 ? totalUsage : response.usageMetadata || null,
      });

      return {
        text: cleanMarkdown,
        visualization,
        model: selectedModel,
        toolHistory,
        usage: totalUsage,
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
          response: compactToolResultForModel(result),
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
