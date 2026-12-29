/**
 * Lightweight Vercel/Serverless TomTom Tool Adapter.
 * Used automatically when running in serverless environments (e.g. Vercel)
 * where spawning long-lived stdio MCP child processes with native DuckDB binaries
 * is not supported. Calls the exact same official TomTom REST APIs directly.
 */

const TOMTOM_BASE = 'https://api.tomtom.com';

export const SERVERLESS_TOOLS = [
  {
    name: 'tomtom-locate-place',
    serverId: 'maps',
    category: { id: 'maps-geo', label: '地理編碼 (Maps)' },
    description:
      'Resolve a named place, landmark, district, or address to exact latitude/longitude coordinates and bounding box using TomTom Geocoding API.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Place name or address, e.g. "台北市政府" or "Taipei 101, Taiwan"',
        },
        countrySet: {
          type: 'string',
          description: 'Optional comma-separated ISO country codes, e.g. "TW"',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'tomtom-discover-places',
    serverId: 'maps',
    category: { id: 'maps-geo', label: 'POI 搜尋 (Maps)' },
    description:
      'Search for POIs, landmarks, businesses, or addresses near coordinates or globally using TomTom Search API.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query or POI keyword' },
        lat: { type: 'number', description: 'Optional center latitude' },
        lon: { type: 'number', description: 'Optional center longitude' },
        radius: { type: 'number', description: 'Optional radius in meters (default 3000)' },
        limit: { type: 'number', description: 'Max results (default 8)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'tomtom-reverse-geocode',
    serverId: 'maps',
    category: { id: 'maps-geo', label: '反向地理編碼 (Maps)' },
    description: 'Convert latitude/longitude coordinates into a human-readable street address.',
    inputSchema: {
      type: 'object',
      properties: {
        latitude: { type: 'number' },
        longitude: { type: 'number' },
      },
      required: ['latitude', 'longitude'],
    },
  },
  {
    name: 'tomtom-plan-route',
    serverId: 'maps',
    category: { id: 'maps-route', label: '路徑規劃 (Maps)' },
    description:
      'Calculate a driving route between origin and destination coordinates with live traffic delay, travel time, distance, and route polyline coordinates.',
    inputSchema: {
      type: 'object',
      properties: {
        origin: {
          type: 'object',
          properties: {
            latitude: { type: 'number' },
            longitude: { type: 'number' },
          },
          required: ['latitude', 'longitude'],
        },
        destination: {
          type: 'object',
          properties: {
            latitude: { type: 'number' },
            longitude: { type: 'number' },
          },
          required: ['latitude', 'longitude'],
        },
        maxAlternatives: {
          type: 'number',
          description: 'Optional number of alternative routes (0-2)',
        },
      },
      required: ['origin', 'destination'],
    },
  },
  {
    name: 'tomtom-traffic-flow-segment',
    serverId: 'analytics',
    category: { id: 'live', label: '即時車流 (Developer API)' },
    description:
      'Get real-time traffic flow for the road segment closest to given coordinates: currentSpeed, freeFlowSpeed, currentTravelTime, freeFlowTravelTime, confidence, and roadClosure.',
    inputSchema: {
      type: 'object',
      properties: {
        point: {
          type: 'object',
          properties: {
            latitude: { type: 'number' },
            longitude: { type: 'number' },
          },
          required: ['latitude', 'longitude'],
        },
        zoom: {
          type: 'number',
          description: 'Zoom level 0-22 (default 15)',
        },
      },
      required: ['point'],
    },
  },
  {
    name: 'tomtom-traffic-incidents',
    serverId: 'analytics',
    category: { id: 'live', label: '即時交通事件 (Developer API)' },
    description:
      'Query live traffic incidents (accidents, jams, lane closures, roadworks) within a bounding box (minLon,minLat,maxLon,maxLat).',
    inputSchema: {
      type: 'object',
      properties: {
        bbox: {
          type: 'string',
          description: 'Bounding box as "minLon,minLat,maxLon,maxLat", e.g. "121.55,25.02,121.58,25.05"',
        },
        bboxes: {
          type: 'array',
          description: 'Optional array of { name, bbox } objects',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              bbox: { type: 'string' },
            },
          },
        },
      },
    },
  },
  {
    name: 'tomtom-route-search',
    serverId: 'analytics',
    category: { id: 'route', label: '路線監控 (MOVE Portal)' },
    description:
      'List all monitored routes configured in your TomTom MOVE Portal account with live delay and travel time.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max routes to return (default 20)' },
      },
    },
  },
  {
    name: 'tomtom-junction-search',
    serverId: 'analytics',
    category: { id: 'junction', label: '路口分析 (MOVE Portal)' },
    description:
      'List all monitored junctions configured in your TomTom MOVE Portal account.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Max junctions to return (default 20)' },
      },
    },
  },
];

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  if (!res.ok) {
    const detail = json?.detailedError?.message || json?.error?.description || text.slice(0, 300);
    throw new Error(`TomTom API HTTP ${res.status}: ${detail}`);
  }
  return json ?? text;
}

function requireKey(key, envName) {
  const cleaned = (key || '').trim();
  if (!cleaned || cleaned.startsWith('your_')) {
    throw new Error(
      `尚未設定 ${envName}。請在 Vercel 專案 Settings → Environment Variables 或網頁右上角「設定」中填入有效的 ${envName}。`
    );
  }
  return cleaned;
}

function samplePoints(points, maxCount = 24) {
  if (!Array.isArray(points) || points.length <= maxCount) return points;
  const step = (points.length - 1) / (maxCount - 1);
  const sampled = [];
  for (let i = 0; i < maxCount; i++) {
    sampled.push(points[Math.round(i * step)]);
  }
  return sampled;
}

export async function callServerlessTomTomTool(name, args = {}, keys = {}) {
  const startedAt = Date.now();
  const devKey = keys.tomtomApiKey || process.env.TOMTOM_API_KEY || '';
  const moveKey = keys.tomtomMovePortalKey || process.env.TOMTOM_MOVE_PORTAL_KEY || '';

  try {
    let data = null;

    if (name === 'tomtom-locate-place') {
      const key = requireKey(devKey, 'TOMTOM_API_KEY');
      const q = encodeURIComponent(args.query || '');
      const country = args.countrySet ? `&countrySet=${encodeURIComponent(args.countrySet)}` : '';
      const url = `${TOMTOM_BASE}/search/2/geocode/${q}.json?key=${encodeURIComponent(key)}&limit=3&language=zh-TW${country}`;
      const raw = await fetchJson(url);
      data = {
        results: (raw.results || []).map((r) => ({
          name: r.poi?.name || r.address?.freeformAddress || args.query,
          address: r.address?.freeformAddress,
          position: r.position,
          boundingBox: r.boundingBox || r.viewport || null,
          type: r.type,
        })),
      };
    } else if (name === 'tomtom-discover-places') {
      const key = requireKey(devKey, 'TOMTOM_API_KEY');
      const q = encodeURIComponent(args.query || '');
      const limit = Math.min(Number(args.limit) || 6, 12);
      let url = `${TOMTOM_BASE}/search/2/search/${q}.json?key=${encodeURIComponent(key)}&limit=${limit}&language=zh-TW`;
      if (typeof args.lat === 'number' && typeof args.lon === 'number') {
        url += `&lat=${args.lat}&lon=${args.lon}&radius=${Number(args.radius) || 3000}`;
      }
      const raw = await fetchJson(url);
      data = {
        results: (raw.results || []).map((r) => ({
          name: r.poi?.name || r.address?.freeformAddress,
          categories: r.poi?.categories || [],
          address: r.address?.freeformAddress,
          position: r.position,
          distMeters: r.dist,
        })),
      };
    } else if (name === 'tomtom-reverse-geocode') {
      const key = requireKey(devKey, 'TOMTOM_API_KEY');
      const url = `${TOMTOM_BASE}/search/2/reverseGeocode/${args.latitude},${args.longitude}.json?key=${encodeURIComponent(key)}&language=zh-TW`;
      const raw = await fetchJson(url);
      data = {
        addresses: (raw.addresses || []).map((a) => ({
          address: a.address?.freeformAddress,
          streetName: a.address?.streetName,
          municipality: a.address?.municipality,
          position: a.position,
        })),
      };
    } else if (name === 'tomtom-plan-route') {
      const key = requireKey(devKey, 'TOMTOM_API_KEY');
      const o = args.origin || {};
      const d = args.destination || {};
      const maxAlt = Math.min(Math.max(Number(args.maxAlternatives) || 0, 0), 2);
      const url = `${TOMTOM_BASE}/routing/1/calculateRoute/${o.latitude},${o.longitude}:${d.latitude},${d.longitude}/json?key=${encodeURIComponent(key)}&traffic=true&maxAlternatives=${maxAlt}&computeTravelTimeFor=all&language=zh-TW`;
      const raw = await fetchJson(url);
      data = {
        routes: (raw.routes || []).map((route, idx) => {
          const allPts = (route.legs || []).flatMap((leg) =>
            (leg.points || []).map((p) => [
              Number(p.latitude.toFixed(5)),
              Number(p.longitude.toFixed(5)),
            ])
          );
          return {
            routeIndex: idx,
            summary: route.summary,
            polylineSampled: samplePoints(allPts, 24),
          };
        }),
      };
    } else if (name === 'tomtom-traffic-flow-segment') {
      const key = requireKey(devKey, 'TOMTOM_API_KEY');
      const pt = args.point || {};
      const zoom = Math.min(Math.max(Number(args.zoom) || 15, 0), 22);
      const url = `${TOMTOM_BASE}/traffic/services/4/flowSegmentData/absolute/${zoom}/json?point=${pt.latitude},${pt.longitude}&key=${encodeURIComponent(key)}`;
      const raw = await fetchJson(url);
      const f = raw.flowSegmentData || {};
      data = {
        point: pt,
        frc: f.frc,
        currentSpeedKmh: f.currentSpeed,
        freeFlowSpeedKmh: f.freeFlowSpeed,
        currentTravelTimeSec: f.currentTravelTime,
        freeFlowTravelTimeSec: f.freeFlowTravelTime,
        delaySec:
          typeof f.currentTravelTime === 'number' && typeof f.freeFlowTravelTime === 'number'
            ? Math.max(0, f.currentTravelTime - f.freeFlowTravelTime)
            : 0,
        confidence: f.confidence,
        roadClosure: f.roadClosure,
      };
    } else if (name === 'tomtom-traffic-incidents') {
      const key = requireKey(devKey, 'TOMTOM_API_KEY');
      const bboxList = Array.isArray(args.bboxes) && args.bboxes.length > 0
        ? args.bboxes
        : args.bbox
          ? [{ name: 'Area', bbox: args.bbox }]
          : [];
      if (bboxList.length === 0) {
        throw new Error('請提供 bbox 參數（格式：minLon,minLat,maxLon,maxLat）');
      }

      const fields = encodeURIComponent(
        '{incidents{type,geometry{type,coordinates},properties{iconCategory,magnitudeOfDelay,events{description,code},startTime,endTime,from,to,length,delay,roadNumbers}}}'
      );

      const allResults = [];
      for (const item of bboxList.slice(0, 3)) {
        const url = `${TOMTOM_BASE}/traffic/services/5/incidentDetails?key=${encodeURIComponent(key)}&bbox=${encodeURIComponent(item.bbox)}&fields=${fields}&language=zh-TW&timeValidityFilter=present`;
        const raw = await fetchJson(url);
        const incidents = (raw.incidents || [])
          .sort((a, b) => (b.properties?.delay || 0) - (a.properties?.delay || 0))
          .slice(0, 20)
          .map((inc) => {
            const props = inc.properties || {};
            const coords = inc.geometry?.coordinates;
            let point = null;
            if (Array.isArray(coords)) {
              const first = Array.isArray(coords[0]) ? coords[0] : coords;
              if (first.length >= 2 && Number.isFinite(first[0]) && Number.isFinite(first[1])) {
                point = { lat: Number(first[1].toFixed(5)), lng: Number(first[0].toFixed(5)) };
              }
            }
            return {
              area: item.name || 'Area',
              iconCategory: props.iconCategory,
              magnitudeOfDelay: props.magnitudeOfDelay,
              delaySec: props.delay || 0,
              lengthMeters: props.length || 0,
              from: props.from || '',
              to: props.to || '',
              roadNumbers: props.roadNumbers || [],
              description: props.events?.[0]?.description || '',
              point,
            };
          });
        allResults.push({
          area: item.name || 'Area',
          bbox: item.bbox,
          totalCount: (raw.incidents || []).length,
          incidents,
        });
      }
      data = { areas: allResults };
    } else if (name === 'tomtom-route-search') {
      const key = requireKey(moveKey, 'TOMTOM_MOVE_PORTAL_KEY');
      const url = `${TOMTOM_BASE}/routemonitoring/3/routes?key=${encodeURIComponent(key)}`;
      const raw = await fetchJson(url);
      const list = Array.isArray(raw) ? raw : raw.routes || raw.items || [];
      data = {
        totalRoutes: list.length,
        routes: list.slice(0, Number(args.limit) || 20),
      };
    } else if (name === 'tomtom-junction-search') {
      const key = requireKey(moveKey, 'TOMTOM_MOVE_PORTAL_KEY');
      const url = `${TOMTOM_BASE}/junctionanalytics/1/junctions?key=${encodeURIComponent(key)}`;
      const raw = await fetchJson(url);
      const list = Array.isArray(raw) ? raw : raw.junctions || raw.items || [];
      data = {
        totalJunctions: list.length,
        junctions: list.slice(0, Number(args.limit) || 20),
      };
    } else {
      throw new Error(`不支援的工具名稱：${name}`);
    }

    const text = JSON.stringify(data);
    return {
      ok: true,
      isError: false,
      serverId: 'serverless',
      durationMs: Date.now() - startedAt,
      text,
      data,
    };
  } catch (error) {
    return {
      ok: false,
      isError: true,
      serverId: 'serverless',
      durationMs: Date.now() - startedAt,
      text: error.message || 'TomTom API 呼叫失敗',
      data: null,
      error: error.message,
    };
  }
}
