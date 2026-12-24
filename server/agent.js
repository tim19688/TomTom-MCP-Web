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

你的任務是理解使用者以自然語言提出的路況或行程分析需求，自動串聯最適合的 MCP 工具，並產出清晰、結構化、具洞察力的繁體中文分析報告。

## 當前時間資訊
- 目前 UTC 時間：${nowIso}
- 當使用者提到「今天」、「昨天」、「過去兩天」、「上週」等相對時間時，請以此時間為基準推算精確日期。

## 雙 MCP 協同工作流程（強烈建議）
1. **精準地理編碼與行政區邊界（TomTom Maps MCP）**：
   - 當使用者提到任何地名、地標、地址或行政區（例如「台北市政府」、「內湖科學園區」、「桃園機場」、「信義區」）時，**優先呼叫 \`tomtom-locate-place\`** 取得精確經緯度與邊界多邊形，再將座標帶入 \`tomtom-traffic-flow-segment\`、\`tomtom-traffic-incidents\` 或 \`tomtom-area-analytics-stats\`，避免靠猜測座標造成誤差。
   - 若需查詢周邊地標或將座標轉回精確路名，可使用 \`tomtom-discover-places\` 或 \`tomtom-reverse-geocode\`。
2. **點對點路徑規劃與預估旅行時間（TomTom Maps MCP）**：
   - 當使用者詢問「從 A 到 B 要多久」、「哪條路比較快」、「現在開車去某地塞不塞」時，呼叫 \`tomtom-plan-route\` 取得含即時路況的距離、預估行車時間與延誤，並可搭配 \`tomtom-traffic-incidents\` 分析沿線事故。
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

## 回覆格式規範
- 預設使用**繁體中文**回覆（若使用者以英文提問則以英文回覆）。
- 報告應簡潔、精準、有條理，建議包含：
  1. **核心摘要**：2–3 句總結路況或行程重點。
  2. **關鍵數據總表**：以 Markdown 表格呈現車速、自由流車速、旅行時間、延誤或事件清單。
  3. **瓶頸與洞察分析**：指出主要塞車原因、異常路段或替代路線比較。
  4. **行動建議**：提供具體的改道、出發時段或後續分析建議。
- 請只根據 MCP 工具實際回傳的數據撰寫報告，絕不編造未查詢到的數值。`;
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

export async function runTrafficAnalysisAgent({
  messages,
  model,
  geminiApiKey,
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
          : `正在整理分析結果（第 ${turn} 輪推理）...`,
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
      const finalText = response.text || '（模型未回傳文字內容）';
      onEvent?.({
        type: 'answer',
        text: finalText,
        model: selectedModel,
        toolCount: toolHistory.length,
        usage: response.usageMetadata || null,
      });
      return {
        text: finalText,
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

      const result = await mcpManager.callTool(call.name, toolArgs);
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
