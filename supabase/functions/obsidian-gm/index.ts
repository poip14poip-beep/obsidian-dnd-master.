import { createClient } from "npm:@supabase/supabase-js@2.119.2";
import { EKDRASIL_ENGINE_BOUNDARY_RULES } from "./upstream-adoption.ts";
import { callWithEkdrasilReadTools } from "./game-master-retrieval.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL") ?? "";
const SUPABASE_PUBLISHABLE_KEY =
  Deno.env.get("SUPABASE_ANON_KEY") ??
  Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
  "";
const ROUTERAI_API_KEY = Deno.env.get("ROUTERAI_API_KEY") ?? "";
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const ALLOWED_MODELS = new Set(["obsidian-free"]);
const ALLOWED_ORIGINS = new Set([
  "https://poip14poip-beep.github.io",
  "https://dbchfgkdrqpjspptoezh.supabase.co",
  "http://localhost:3000",
  "http://localhost:5173",
]);

type JsonRecord = Record<string, unknown>;
type ModelAttempt = { id: string; format: "schema" | "json" };
const MODEL_ATTEMPTS: ModelAttempt[] = [
  // Cost-efficient default for ordinary narration and low-risk turns.
  { id: "deepseek/deepseek-v4.1-flash", format: "schema" },
  // Stronger narrative/reasoning route for character dossiers and consequential turns.
  { id: "anthropic/claude-sonnet-5.5", format: "schema" },
  // Independent provider fallback if both primary routes are unavailable.
  { id: "google/gemini-4-argon", format: "schema" },
];

function corsHeaders(origin: string | null): HeadersInit {
  return {
    "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "null",
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type, x-supabase-api-version, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}
function json(body: unknown, status: number, cors: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const EKDRASIL_CANON_SHA256 = "6a3aaef38a0275c72970af5a78cd3600762761b5dac6337c34dbd8a38b0a2fc4";
function isEkdrasilCanonV24(value: unknown): value is JsonRecord {
  if (!isRecord(value) || typeof value.content !== "string") return false;
  return typeof value.title === "string" && value.title.includes("2.4") &&
    Number(value.version) >= 4 && value.sha256 === EKDRASIL_CANON_SHA256 &&
    value.content.startsWith("# ЭКДРАСИЛЬ") &&
    value.content.includes("Полная каноническая редакция 2.4") &&
    value.content.includes("## 250. Итоговый принцип живого канона") &&
    value.content.includes("КОНЕЦ ПОЛНОЙ КАНОНИЧЕСКОЙ РЕДАКЦИИ 2.4");
}

function compactAuditValue(value: unknown, depth = 0, key = ""): unknown {
  if (typeof value === "string") {
    const limit = key === "sourceText" ? 16_000 : key === "sourceTextTail" ? 10_000 : key === "sourceDossier" ? 5_000 : 1200;
    return value.length > limit ? value.slice(0, limit) + "…[сокращено]" : value;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (depth >= 6) return "[вложенные данные сокращены]";
  if (Array.isArray(value)) return value.slice(0, 24).map((item) => compactAuditValue(item, depth + 1));
  if (isRecord(value)) {
    const entries = Object.entries(value).slice(0, 70).map(([childKey, item]) => [childKey, compactAuditValue(item, depth + 1, childKey)]);
    return Object.fromEntries(entries);
  }
  return String(value);
}
function validateSchema(value: unknown, schema: JsonRecord): boolean {
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  const type = schema.type;
  if (type === "object") {
    if (!isRecord(value)) return false;
    const properties = isRecord(schema.properties) ? schema.properties : {};
    const required = Array.isArray(schema.required) ? schema.required.filter((x): x is string => typeof x === "string") : [];
    if (required.some((key) => !(key in value))) return false;
    if (schema.additionalProperties === false && Object.keys(value).some((key) => !(key in properties))) return false;
    return Object.entries(properties).every(([key, child]) => !(key in value) || (isRecord(child) && validateSchema(value[key], child)));
  }
  if (type === "array") {
    return Array.isArray(value) &&
      (typeof schema.maxItems !== "number" || value.length <= schema.maxItems) &&
      (!isRecord(schema.items) || value.every((item) => validateSchema(item, schema.items as JsonRecord)));
  }
  if (Array.isArray(type)) {
    const allowed = type as unknown[];
    const matches = (candidate: unknown): boolean => {
      if (candidate === "null") return value === null;
      if (candidate === "string") return typeof value === "string";
      if (candidate === "integer") return Number.isInteger(value);
      if (candidate === "number") return typeof value === "number" && Number.isFinite(value);
      if (candidate === "boolean") return typeof value === "boolean";
      if (candidate === "object") return isRecord(value);
      if (candidate === "array") return Array.isArray(value);
      return false;
    };
    const matched = allowed.some(matches);
    return matched && !(typeof value === "string" && typeof schema.maxLength === "number" && value.length > schema.maxLength);
  }
  if (type === "string") return typeof value === "string" &&
    (typeof schema.maxLength !== "number" || value.length <= schema.maxLength);
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  if (type === "boolean") return typeof value === "boolean";
  if (Array.isArray(schema.enum)) return schema.enum.includes(value);
  return true;
}
const GAME_TURN_STRING_LIMITS: Record<string, number> = {
  narration: 900, campaignMemory: 600, sensoryDescription: 1100,
  spatialAccounting: 450, mechanics: 800, consequences: 550,
  resourceAccounting: 450, nextAction: 300, summary: 160,
  worldOutcome: 350, newInGameDate: 120, consequenceText: 350,
  environmentReason: 250, clarificationQuestion: 300,
  weather: 120, lighting: 100, visibility: 100, wind: 100,
  precipitation: 100, ambientSounds: 140, ambientSmells: 140, notes: 260,
  label: 100, formula: 80, result: 100,
  name: 100, role: 150, goals: 220, resources: 180,
  attitudeToPlayer: 160, reason: 220, factSummary: 220,
  acquisitionPath: 150, title: 140, description: 300,
  reward: 160, sourcePath: 160, objectives: 140,
  inventory: 180, recovery: 140, stateNotes: 220,
};

const GAME_TURN_ARRAY_LIMITS: Record<string, number> = {
  rolls: 4, npcChanges: 5, knowledgeAdditions: 3,
  playerKnowledgeAdditions: 3, questChanges: 3, objectives: 4,
  inventory: 5, resources: 8, conditions: 6, stateNotes: 6,
};

function boundGameTurnSchema(schema: JsonRecord): JsonRecord {
  const visit = (node: JsonRecord, key = ""): JsonRecord => {
    const result: JsonRecord = { ...node };
    const type = result.type;
    if (type === "string" || (Array.isArray(type) && type.includes("string"))) {
      const requested = GAME_TURN_STRING_LIMITS[key] ?? 240;
      const existing = Number(result.maxLength);
      result.maxLength = Number.isFinite(existing) && existing > 0
        ? Math.min(existing, requested)
        : requested;
    }
    if (type === "array") {
      const requested = GAME_TURN_ARRAY_LIMITS[key] ?? 6;
      const existing = Number(result.maxItems);
      result.maxItems = Number.isFinite(existing) && existing > 0
        ? Math.min(existing, requested)
        : requested;
      if (isRecord(result.items)) result.items = visit(result.items, key);
    }
    if (isRecord(result.properties)) {
      result.properties = Object.fromEntries(
        Object.entries(result.properties).map(([childKey, child]) =>
          [childKey, isRecord(child) ? visit(child, childKey) : child]),
      );
    }
    return result;
  };
  return visit(schema);
}

function outputText(message: JsonRecord): string {
  const content = message.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => isRecord(part) && typeof part.text === "string" ? part.text : "").join("\n").trim();
  }
  return "";
}
const identitySchema: JsonRecord = {
  type: "object", additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 2, maxLength: 70 },
    species: { type: "string", enum: ["Human","Elf","Dark Elf","Gnome","Red Dwarf","Half-Elf","Beastfolk"] },
    className: { type: "string", enum: ["Fighter","Rogue","Barbarian"] },
    background: { type: "string", enum: ["Acolyte","Criminal","Sage","Soldier"] },
    birthplace: { type: "string", enum: ["Вальдгард","Элион","Аэлиндор","Кхар-Дорн","Крейнхольм","Тар-Нер","Равенск","Морвейн","Греймарк","Азра-Кал","Рахимар","Ша-Мер","Вальдрум","Скайнхейм","Эйргард","Морнхольд"] },
    ageYears: { type: "integer" },
    genderPresentation: { type: "string", minLength: 2, maxLength: 50 },
    family: { type: "string", minLength: 20, maxLength: 220 },
    upbringing: { type: "string", minLength: 20, maxLength: 220 },
    lifeEvents: { type: "array", minItems: 2, maxItems: 3, items: { type: "string", minLength: 12, maxLength: 180 } },
    personalityTraits: { type: "array", minItems: 2, maxItems: 3, items: { type: "string", minLength: 3, maxLength: 70 } },
    ideal: { type: "string", minLength: 8, maxLength: 140 },
    bond: { type: "string", minLength: 8, maxLength: 140 },
    flaw: { type: "string", minLength: 8, maxLength: 140 },
    motivation: { type: "string", minLength: 15, maxLength: 180 },
    preCampaignDesire: { type: "string", minLength: 15, maxLength: 180 }
  },
  required: ["name","species","className","background","birthplace","ageYears","genderPresentation","family","upbringing","lifeEvents","personalityTraits","ideal","bond","flaw","motivation","preCampaignDesire"]
};
const appearanceSchema: JsonRecord = {
  type: "object", additionalProperties: false,
  properties: {
    appearance: { type: "string" },
    appearanceDetails: { type: "object", additionalProperties: false, properties: {
      height:{type:"string"},build:{type:"string"},skin:{type:"string"},hair:{type:"string"},eyes:{type:"string"},face:{type:"string"},
      clothing:{type:"string"},footwear:{type:"string"},accessories:{type:"string"},distinctiveFeatures:{type:"string"},firstImpression:{type:"string"}
    }, required:["height","build","skin","hair","eyes","face","clothing","footwear","accessories","distinctiveFeatures","firstImpression"] }
  }, required:["appearance","appearanceDetails"]
};
const storySchema: JsonRecord = {
  type:"object",additionalProperties:false,
  properties:{
    biography:{type:"string"},birthplaceSource:{type:"string"},canonBasis:{type:"array",items:{type:"string"}},
    inventedDetailsNotice:{type:"string"}
  },required:["biography","birthplaceSource","canonBasis","inventedDetailsNotice"]
};
const originsSchema: JsonRecord = {
  type:"object",additionalProperties:false,
  properties:{
    skillOrigins:{type:"array",items:{type:"string"}},
    weaponBackground:{type:"string"},equipmentBackground:{type:"string"}
  },required:["skillOrigins","weaponBackground","equipmentBackground"]
};
const auditItem = { type: "string", maxLength: 140 };
const auditList = { type: "array", items: auditItem, maxItems: 2 };
const compatibilitySchema: JsonRecord = {
  type: "object", additionalProperties: false,
  properties: {
    status: { type: "string", enum: ["COMPATIBLE", "COMPATIBLE_WITH_NOTES", "INCOMPATIBLE", "INSUFFICIENT_DATA"] },
    summary: { type: "string", maxLength: 260 },
    supportedFacts: auditList,
    conflicts: auditList,
    unknowns: auditList,
    requiredChanges: auditList
  },
  required: ["status", "summary", "supportedFacts", "conflicts", "unknowns", "requiredChanges"]
};
const biographySchema: JsonRecord = {
  type: "object", additionalProperties: false,
  properties: {
    ageYears: { type: ["integer", "null"] },
    ageCertainty: { type: "string", enum: ["KNOWN", "APPROXIMATE", "UNKNOWN"] },
    genderPresentation: { type: "string" },
    appearance: { type: "string" },
    appearanceDetails: {
      type: "object", additionalProperties: false,
      properties: {
        height: { type: "string" }, build: { type: "string" }, skin: { type: "string" },
        hair: { type: "string" }, eyes: { type: "string" }, face: { type: "string" },
        clothing: { type: "string" }, footwear: { type: "string" }, accessories: { type: "string" },
        distinctiveFeatures: { type: "string" }, firstImpression: { type: "string" }
      },
      required: ["height","build","skin","hair","eyes","face","clothing","footwear","accessories","distinctiveFeatures","firstImpression"]
    },
    birthplace: { type: "string" },
    birthplaceSource: { type: "string" },
    family: { type: "string" },
    upbringing: { type: "string" },
    lifeEvents: { type: "array", items: { type: "string" } },
    personalityTraits: { type: "array", items: { type: "string" } },
    ideal: { type: "string" },
    bond: { type: "string" },
    flaw: { type: "string" },
    motivation: { type: "string" },
    preCampaignDesire: { type: "string" },
    biography: { type: "string" },
    skillOrigins: { type: "array", items: { type: "string" } },
    weaponBackground: { type: "string" },
    equipmentBackground: { type: "string" },
    canonBasis: { type: "array", items: { type: "string" } },
    inventedDetailsNotice: { type: "string" },
  },
  required: ["ageYears","ageCertainty","genderPresentation","appearance","appearanceDetails","birthplace","birthplaceSource","family","upbringing","lifeEvents","personalityTraits","ideal","bond","flaw","motivation","preCampaignDesire","biography","skillOrigins","weaponBackground","equipmentBackground","canonBasis","inventedDetailsNotice"],
};

// The random-character operation returns the complete dossier in one response.
// This avoids a second browser-to-edge request after identity selection.
function tokens(usage: unknown): { input_tokens?: number; output_tokens?: number } | undefined {
  if (!isRecord(usage)) return undefined;
  const input = Number(usage.prompt_tokens);
  const output = Number(usage.completion_tokens);
  return {
    ...(Number.isFinite(input) ? { input_tokens: input } : {}),
    ...(Number.isFinite(output) ? { output_tokens: output } : {}),
  };
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const cors = corsHeaders(origin);
  if (req.method === "OPTIONS") {
    if (!origin || !ALLOWED_ORIGINS.has(origin)) return new Response("Origin not allowed", { status: 403 });
    return new Response("ok", { headers: cors });
  }
  if (req.method !== "POST") return json({ error: { code: "METHOD_NOT_ALLOWED", message: "Only POST is supported." } }, 405, cors);
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return json({ error: { code: "ORIGIN_NOT_ALLOWED", message: "This app origin is not allowed." } }, 403, cors);

  const declaredLength = Number(req.headers.get("content-length") ?? "0");
  if (declaredLength > 3_500_000) return json({ error: { code: "REQUEST_TOO_LARGE", message: "Request is too large." } }, 413, cors);
  const authorization = req.headers.get("authorization") ?? "";
  const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
  if (!tokenMatch) return json({ error: { code: "AUTH_REQUIRED", message: "Sign in to use the game master." } }, 401, cors);
  if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
    return json({ error: { code: "SERVER_CONFIGURATION_INCOMPLETE", message: "Supabase server configuration is incomplete." } }, 503, cors);
  }
  const authClient = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: authData, error: authError } = await authClient.auth.getUser(tokenMatch[1]);
  if (authError || !authData.user) {
    console.error("[obsidian-gm] auth rejected", authError?.message ?? "user missing");
    return json({ error: { code: "INVALID_SESSION", message: "Your session is invalid or expired. Sign in again." } }, 401, cors);
  }
  console.log("[obsidian-gm] authenticated request", { userId: authData.user.id });
  let rawBody: string;
  try { rawBody = await req.text(); }
  catch { return json({ error: { code: "INVALID_BODY", message: "Could not read request body." } }, 400, cors); }
  if (rawBody.length > 3_500_000) return json({ error: { code: "REQUEST_TOO_LARGE", message: "Request is too large." } }, 413, cors);

  let body: unknown;
  try { body = JSON.parse(rawBody); }
  catch { return json({ error: { code: "INVALID_JSON", message: "Request body must be valid JSON." } }, 400, cors); }
  if (isRecord(body) && body.operation === "STORE_GM_SOURCE") {
    const sourceKind = body.sourceKind;
    const title = body.title;
    const content = body.content;
    if (sourceKind !== "OBSIDIAN_MASTER_PROMPT" && sourceKind !== "SRD_5_2_1" && sourceKind !== "EKDRASIL_WORLD_BIBLE" && sourceKind !== "CHARACTER_GENERATION_GUIDE") {
      return json({ error: { code: "INVALID_GM_SOURCE_KIND", message: "Unsupported master source type." } }, 400, cors);
    }
    if (typeof title !== "string" || !title.trim() || typeof content !== "string" ||
        !content.trim() || content.length > 2_500_000) {
      return json({ error: { code: "INVALID_GM_SOURCE", message: "Файл пуст или превышает допустимый размер 2,5 млн символов." } }, 400, cors);
    }
    if (!SUPABASE_SERVICE_ROLE_KEY) {
      return json({ error: { code: "PRIVATE_VAULT_NOT_CONFIGURED", message: "Не настроен серверный доступ к закрытому хранилищу мастера." } }, 503, cors);
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
    const sha256 = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
    const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await serviceClient.rpc("obsidian_api_upsert_gm_base", {
      p_source_kind: sourceKind,
      p_title: title.trim(),
      p_content: content,
      p_sha256: sha256,
    });
    if (error) return json({ error: { code: "PRIVATE_VAULT_WRITE_FAILED", message: "Не удалось сохранить закрытый документ мастера." } }, 500, cors);
    return json({ stored: true, source: data }, 200, cors);
  }

  if (isRecord(body) && body.operation === "CHECK_SERVER_READINESS") {
    if (!SUPABASE_SERVICE_ROLE_KEY) return json({ ready: false, checks: {}, error: "PRIVATE_VAULT_NOT_CONFIGURED" }, 503, cors);
    const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await serviceClient.rpc("obsidian_api_get_gm_base");
    if (error || !isRecord(data)) return json({ ready: false, checks: {}, error: "PRIVATE_VAULT_UNAVAILABLE" }, 503, cors);
    const required = ["OBSIDIAN_MASTER_PROMPT", "SRD_5_2_1", "EKDRASIL_WORLD_BIBLE", "CHARACTER_GENERATION_GUIDE"];
    const checks = Object.fromEntries(required.map((kind) => {
      const entry = data[kind];
      return [kind, isRecord(entry) && typeof entry.content === "string" && entry.content.trim().length > 0];
    })) as Record<string, boolean>;
    const obsidian = data.OBSIDIAN_MASTER_PROMPT;
    const rules = data.SRD_5_2_1;
    checks.OBSIDIAN_MASTER_PROMPT = isRecord(obsidian) &&
      typeof obsidian.content === "string" && obsidian.content.trim().length > 0 &&
      typeof obsidian.title === "string" && obsidian.title.includes("4.1");
    checks.SRD_5_2_1 = isRecord(rules) &&
      typeof rules.content === "string" && rules.content.trim().length > 0 &&
      typeof rules.title === "string" && rules.title.includes("5.2.1") &&
      Number(rules.version) >= 2;
    checks.EKDRASIL_WORLD_BIBLE = isEkdrasilCanonV24(data.EKDRASIL_WORLD_BIBLE);
    checks.ROUTERAI_API_KEY = Boolean(ROUTERAI_API_KEY);
    const canon = isRecord(data.EKDRASIL_WORLD_BIBLE) ? data.EKDRASIL_WORLD_BIBLE : {};
    const ready = Object.values(checks).every(Boolean);
    return json({
      ready,
      checks,
      canon: {
        edition: "2.4",
        sourceVersion: typeof canon.version === "number" ? canon.version : null,
        sha256: typeof canon.sha256 === "string" ? canon.sha256 : null,
      },
    }, ready ? 200 : 503, cors);
  }

  const isCompatibilityRequest = isRecord(body) && body.operation === "VALIDATE_CHARACTER_COMPATIBILITY";
  console.log("[obsidian-gm] operation received", { operation: isRecord(body) ? String(body.operation ?? "GAME_TURN") : "INVALID_BODY", bodyLength: rawBody.length });
  const isBiographyRequest = isRecord(body) && ["GENERATE_CHARACTER_BIOGRAPHY","GENERATE_CHARACTER_APPEARANCE","GENERATE_CHARACTER_STORY","GENERATE_CHARACTER_ORIGINS"].includes(String(body.operation));
  const isAppearanceRequest = isRecord(body) && body.operation === "GENERATE_CHARACTER_APPEARANCE";
  const isStoryRequest = isRecord(body) && body.operation === "GENERATE_CHARACTER_STORY";
  const isOriginsRequest = isRecord(body) && body.operation === "GENERATE_CHARACTER_ORIGINS";
  const isIdentityRequest = isRecord(body) && body.operation === "GENERATE_RANDOM_CHARACTER_IDENTITY";
  const requestBody: JsonRecord = isRecord(body) ? body : {};
  if (!ROUTERAI_API_KEY) {
    return json({ error: {
      code: "ROUTERAI_SECRET_MISSING",
      message: "Не настроен RouterAI. Добавь ROUTERAI_API_KEY в Supabase → Edge Functions → Secrets.",
    } }, 503, cors);
  }

  const commonRequestValid = typeof requestBody.model === "string" && ALLOWED_MODELS.has(requestBody.model) &&
    typeof requestBody.instructions === "string" && requestBody.instructions.length >= 1 && requestBody.instructions.length <= 250_000 &&
    typeof requestBody.input === "string" && requestBody.input.length >= 1 && requestBody.input.length <= 700_000;
  const turnRequestValid = isRecord(requestBody.text) && isRecord(requestBody.text.format) &&
    requestBody.text.format.type === "json_schema" && requestBody.text.format.name === "obsidian_game_turn" &&
    requestBody.text.format.strict === true && isRecord(requestBody.text.format.schema);
  if (!commonRequestValid || (!isBiographyRequest && !isIdentityRequest && !isCompatibilityRequest && !turnRequestValid)) {
    return json({ error: { code: "INVALID_REQUEST", message: "The game-master request has an invalid shape or unsupported model." } }, 400, cors);
  }
  let inputText = requestBody.input as string;
  if (isCompatibilityRequest || isStoryRequest) {
    try {
      const parsedInput = JSON.parse(inputText);
      inputText = JSON.stringify(compactAuditValue(parsedInput));
      const maxInputLength = isCompatibilityRequest ? 34_000 : 12_000;
      if (inputText.length > maxInputLength) inputText = inputText.slice(0, maxInputLength);
    } catch { /* keep the original input so malformed dossiers are reported accurately */ }
  }
  const instructionText = requestBody.instructions as string;
  const selectedSchema: JsonRecord = isCompatibilityRequest ? compatibilitySchema : isIdentityRequest ? identitySchema : isAppearanceRequest ? appearanceSchema : isStoryRequest ? storySchema : isOriginsRequest ? originsSchema : isBiographyRequest ? biographySchema : (((requestBody.text as JsonRecord).format as JsonRecord).schema as JsonRecord);
  const schema: JsonRecord = isRecord(body) && body.operation === "GAME_TURN" ? boundGameTurnSchema(selectedSchema) : selectedSchema;
  const schemaName = isCompatibilityRequest ? "obsidian_character_compatibility" : isIdentityRequest ? "obsidian_random_character_identity" : isAppearanceRequest ? "obsidian_character_appearance" : isStoryRequest ? "obsidian_character_story" : isOriginsRequest ? "obsidian_character_origins" : isBiographyRequest ? "obsidian_character_biography" : "obsidian_game_turn";
  if (!SUPABASE_SERVICE_ROLE_KEY) {
    return json({ error: { code: "PRIVATE_VAULT_NOT_CONFIGURED", message: "Не настроено закрытое хранилище документов мастера." } }, 503, cors);
  }
  const serviceClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: privateSources, error: privateSourcesError } = await serviceClient.rpc(
    "obsidian_api_get_gm_base",
  );
  if (privateSourcesError || !isRecord(privateSources) ||
      !isRecord(privateSources.OBSIDIAN_MASTER_PROMPT) ||
      typeof privateSources.OBSIDIAN_MASTER_PROMPT.content !== "string" ||
      typeof privateSources.OBSIDIAN_MASTER_PROMPT.title !== "string" ||
      !privateSources.OBSIDIAN_MASTER_PROMPT.title.includes("4.1")) {
    console.error("[obsidian-gm] private source read failed", privateSourcesError?.message ?? "missing master prompt");
    return json({ error: {
      code: "OBSIDIAN_MASTER_PROMPT_NOT_CONFIGURED",
      message: "В постоянную базу мастера ещё не добавлен ОБСИДИАН 4.1. Игровой запрос не отправлен.",
    } }, 503, cors);
  }
  console.log("[obsidian-gm] private sources loaded", { operation: isCompatibilityRequest ? "VALIDATE_CHARACTER_COMPATIBILITY" : String(requestBody.operation ?? "GAME_TURN"), masterPromptChars: privateSources.OBSIDIAN_MASTER_PROMPT.content.length, rulesChars: isRecord(privateSources.SRD_5_2_1) && typeof privateSources.SRD_5_2_1.content === "string" ? privateSources.SRD_5_2_1.content.length : 0, canonChars: isRecord(privateSources.EKDRASIL_WORLD_BIBLE) && typeof privateSources.EKDRASIL_WORLD_BIBLE.content === "string" ? privateSources.EKDRASIL_WORLD_BIBLE.content.length : 0 });
  const masterPrompt = privateSources.OBSIDIAN_MASTER_PROMPT.content;
  const rulesDoc = isRecord(privateSources.SRD_5_2_1) && typeof privateSources.SRD_5_2_1.content === "string"
    ? privateSources.SRD_5_2_1.content : "";
  // Story/appearance/origin generation does not need the 1.4 MB SRD document.
  // Skip its split/scoring work to stay below the Edge CPU limit.
  // Compatibility audits are strictly about Ekdrasil lore; do not load or rank SRD rules.
  const needsRulesContext = !isStoryRequest && !isAppearanceRequest && !isIdentityRequest && !isOriginsRequest && !isCompatibilityRequest;
  const ruleParagraphs = needsRulesContext
    ? rulesDoc.split(String.fromCharCode(10) + String.fromCharCode(10)).map((part) => part.trim()).filter((part) => part.length > 80)
    : [];
  const canonSource = privateSources.EKDRASIL_WORLD_BIBLE;
  if (!isEkdrasilCanonV24(canonSource)) {
    console.error("[obsidian-gm] canonical source version rejected", {
      title: isRecord(canonSource) ? canonSource.title ?? null : null,
      version: isRecord(canonSource) ? canonSource.version ?? null : null,
      sha256: isRecord(canonSource) ? canonSource.sha256 ?? null : null,
    });
    return json({ error: {
      code: "EKDRASIL_CANON_VERSION_MISMATCH",
      message: "Мастер остановлен: требуется полная каноническая редакция Экдрасиля 2.4. Старая редакция не будет использована.",
    } }, 503, cors);
  }
  const canonDoc = canonSource.content;
  const characterGuide = isRecord(privateSources.CHARACTER_GENERATION_GUIDE) && typeof privateSources.CHARACTER_GENERATION_GUIDE.content === "string"
    ? privateSources.CHARACTER_GENERATION_GUIDE.content : "";
  const canonParagraphs = canonDoc.split(String.fromCharCode(10) + String.fromCharCode(10))
    .map((part) => part.trim()).filter((part) => part.length > 60)
    .map((paragraph) => ({ paragraph, haystack: paragraph.toLowerCase() }));

  if (!rulesDoc.trim() || !isRecord(privateSources.SRD_5_2_1) ||
      typeof privateSources.SRD_5_2_1.title !== "string" ||
      !privateSources.SRD_5_2_1.title.includes("5.2.1") ||
      Number(privateSources.SRD_5_2_1.version) < 2) {
    return json({ error: {
      code: "SRD_SOURCE_NOT_CONFIGURED",
      message: "Требуется полный D&D 2024 System Reference Document 5.2.1. Игровой запрос не отправлен.",
    } }, 503, cors);
  }
  let actionText = inputText.toLowerCase();
  try {
    const parsedInput = JSON.parse(inputText);
    if (isRecord(parsedInput) && typeof parsedInput.action === "string") actionText = parsedInput.action.toLowerCase();
  } catch { /* use raw input for matching */ }
  if (isBiographyRequest || isIdentityRequest) actionText = inputText.toLowerCase();
  const mappedTerms: string[] = [];
  if (isIdentityRequest) mappedTerms.push("fighter","rogue","barbarian","character classes","background","species","origin feat","ability score");
  if (/атак|удар|оруж|бой|инициатив|стреля|стрельн|выстрел|стрельб|лук|арбалет|метательн/.test(actionText)) mappedTerms.push("attack", "combat", "weapon", "initiative", "attack roll", "ranged attack", "ranged weapon attack", "longbow", "shortbow", "crossbow", "ammunition");
  if (/урон|поврежден/.test(actionText)) mappedTerms.push("damage", "damage roll", "resistance", "vulnerability");
  if (/спасброс|сопротив/.test(actionText)) mappedTerms.push("saving throw", "saving throws");
  if (/провер|навык|характеристик/.test(actionText)) mappedTerms.push("ability check", "d20 test", "skill");
  if (/скрыт|незамет|прят|крад/.test(actionText)) mappedTerms.push("stealth", "hide", "invisible");
  if (/восприят|замет|осмотр|вниман/.test(actionText)) mappedTerms.push("perception", "search", "study");
  if (/заклин|маг|колдов|концентрац/.test(actionText)) mappedTerms.push("spellcasting", "spell", "concentration");
  if (/движ|перемещ|скорост|прыж|лаз|плав/.test(actionText)) mappedTerms.push("movement", "speed", "difficult terrain", "jump", "climb");
  if (/состояни|слеп|испуг|отрав|яд/.test(actionText)) mappedTerms.push("condition", "conditions", "poisoned", "frightened", "blinded");
  if (/отдых|восстанов/.test(actionText)) mappedTerms.push("long rest", "short rest", "resting");
  if (/перегруз|вес|грузоподъем/.test(actionText)) mappedTerms.push("carrying capacity", "encumbrance", "push", "drag", "lift");
  if (/смерт|умира|без созн/.test(actionText)) mappedTerms.push("death saving throw", "dying", "stabilize");
  if (/класс|боец|воин|особенност/.test(actionText)) mappedTerms.push("fighter", "character classes", "class features");
  if (isCompatibilityRequest) mappedTerms.push(
    "character creation", "character sheet", "character origins", "species", "background",
    "ability scores", "ability score improvement", "proficiency bonus", "saving throw proficiency",
    "skill proficiency", "class features", "class level", "level advancement", "origin feat",
    "weapon", "weapon mastery", "armor", "shield", "equipment", "starting equipment",
    "adventuring gear", "tools", "coins", "carrying capacity", "weight", "encumbrance",
    "spellcasting", "spells", "magic items", "languages", "hit points", "armor class"
  );
  const isPlayerAttackAction = /стреля|стрельн|выстрел|стрельб|пуска\w*.{0,24}стрел|выпуска\w*.{0,24}стрел|атак|наношу удар|бью.{0,24}(по|в)/i.test(actionText);
  const ruleTerms = [...new Set([...actionText.split(/[^a-z0-9а-яё]+/i), ...mappedTerms].filter((term) => term.length > 3))];
  const selectedRules = ruleParagraphs
    .map((paragraph) => ({ paragraph, haystack: paragraph.toLowerCase() }))
    .map(({ paragraph, haystack }) => ({ paragraph, score: ruleTerms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, isCompatibilityRequest ? 8 : 12)
    .map((item) => isCompatibilityRequest ? item.paragraph.slice(0, 1100) : item.paragraph);
  const rulesContext = selectedRules.length
    ? "ПОДТВЕРЖДЁННЫЕ ФРАГМЕНТЫ SRD 5.2.1:" + String.fromCharCode(10) + selectedRules.join(String.fromCharCode(10) + String.fromCharCode(10))
    : "SRD 5.2.1: релевантные фрагменты не найдены; не выдумывай точные механические детали, если они не подтверждены.";
  const canonSearchParts = [actionText];
  if (isIdentityRequest) canonSearchParts.push("Вальдгард Элион Аэлиндор Кхар-Дорн Крейнхольм Тар-Нер Равенск Морвейн Греймарк Азра-Кал Рахимар Ша-Мер Вальдрум Скайнхейм Эйргард Морнхольд", "Том XI §44", "народ культура город происхождение");
  try {
    const parsed = JSON.parse(inputText);
    if (isRecord(parsed)) {
      const campaign = isRecord(parsed.campaign) ? parsed.campaign : {};
      const character = isRecord(parsed.playerCharacterState) ? parsed.playerCharacterState : {};
      canonSearchParts.push(
        String(campaign.startLocationName ?? ""),
        String(campaign.currentInGameDate ?? ""),
        String(campaign.startNarrative ?? ""),
        String(character.speciesAndClass ?? ""),
        JSON.stringify(parsed.parsedDossier ?? parsed.character ?? parsed.generationBasis ?? {}),
      );
      for (const key of ["knownLocations", "knownNpcs", "knownFactions"] as const) {
        const records = parsed[key];
        if (Array.isArray(records)) {
          for (const item of records) if (isRecord(item)) canonSearchParts.push(String(item.name ?? ""));
        }
      }
    }
  } catch { /* action text remains the safe minimum query */ }
  const canonTerms = [...new Set([...canonSearchParts.join(" ").toLowerCase().split(/[^a-z0-9а-яё]+/i), ...mappedTerms].filter((term) => term.length > 3))];
  const selectedCanon = canonParagraphs
    .map(({ paragraph, haystack }) => {
      const score = canonTerms.reduce((sum, term) => sum + (haystack.includes(term) ? 1 : 0), 0);
      const headingBoost = /^#{1,4}\s/m.test(paragraph) ? 1 : 0;
      return { paragraph, score: score + headingBoost };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, isCompatibilityRequest ? 6 : isStoryRequest ? 5 : 18)
    .map((item) => isCompatibilityRequest ? item.paragraph.slice(0, 900) : isStoryRequest ? item.paragraph.slice(0, 700) : item.paragraph);
  const canonAuthority = [
    "ИСТОЧНИК ИСТИНЫ: Ekdrasil_Master_Canon_v2.4.md — полная редакция 2.4, 41 том, 250 нумерованных разделов. SHA-256 исходного файла: " + EKDRASIL_CANON_SHA256 + ".",
    "СОВРЕМЕННОЕ СОСТОЯНИЕ ГЛОБАЛЬНОГО МИРА: 2000 год. Глобальная хроника заканчивается 2000 годом; события после него не предопределены и развиваются отдельно в каждой кампании либо по отдельно утверждённому сценарию.",
    "СТАТУСЫ ИСТОЧНИКОВ: CANON-CORE и CANON-EXPANDED редакции 2.4 — действующий мировой канон. CAMPAIGN-STATE — только состояние конкретной кампании; никогда не переносить его в глобальную хронику или другую кампанию без отдельного утверждения владельца мира.",
    "РАЗДЕЛЕНИЕ ЗНАНИЙ: знание мастера о действительной истине не означает, что её знают персонаж игрока, NPC или фракция. Каждое знание NPC должно иметь путь получения и источник в событиях кампании. Различай действительное событие, документальное подтверждение, слух и личное убеждение.",
    "ЗАЩИТА МИРА: не добавляй четвёртое измерение, не меняй устройство Рая, Экдрасиля и Ада, законы душ, благодати и брешей, а также крупные исторические, географические и политические факты. Новые локальные детали допустимы только без противоречия редакции 2.4.",
    "НЕИЗВЕСТНОЕ: отсутствие фрагмента в текущей выборке не доказывает отсутствие факта в полной энциклопедии. Не выдумывай. Уточняй либо используй UNKNOWN; при спорном факте ищи подтверждение в источнике.",
  ].join(String.fromCharCode(10) + String.fromCharCode(10));
  const canonContext = selectedCanon.length
    ? canonAuthority + String.fromCharCode(10) + String.fromCharCode(10) +
      "РЕЛЕВАНТНЫЕ ФРАГМЕНТЫ ПОЛНОЙ ХРОНИКИ 2.4:" + String.fromCharCode(10) +
      selectedCanon.join(String.fromCharCode(10) + String.fromCharCode(10))
    : canonAuthority + String.fromCharCode(10) + String.fromCharCode(10) +
      "Релевантные фрагменты по запросу не найдены. Не выдумывай сведения о мире; используй UNKNOWN и не заменяй отсутствие фрагмента вымышленным фактом.";

  const isCharacterGeneration = isBiographyRequest || isIdentityRequest || isCompatibilityRequest || /созда(й|ть|ние).{0,40}персонаж|генерац.{0,30}персонаж|биографи.{0,30}персонаж|character generation/i.test(actionText);
  const isGameTurnRequest = isRecord(body) && body.operation === "GAME_TURN";
  const highImpactTurn = isBiographyRequest || isIdentityRequest || /атак|бой|урон|ранен|смерт|спасброс|заклин|ресурс|инвентар|деньг|фракц|npc|переговор|обман|скрыт|задани|квест|проклят|мутац/i.test(actionText);
  // Character creation must finish comfortably inside the Edge Function wall-clock limit.
  // Two bounded attempts are more reliable than three long sequential waits.
  // Character generation is one bounded upstream call. Sequential model fallbacks
  // keep the HTTP request alive too long and the mobile client drops it.
  const orderedModelAttempts = isCompatibilityRequest
    // Keep the audit inside the mobile request window; DeepSeek first, Claude fallback.
    ? [MODEL_ATTEMPTS[0]!, MODEL_ATTEMPTS[1]!]
    : isStoryRequest
      // Keep a fast primary and an independent fallback; avoid the slow narrative route.
      ? [MODEL_ATTEMPTS[0]!, MODEL_ATTEMPTS[2]!]
      : isIdentityRequest || isBiographyRequest
        ? [MODEL_ATTEMPTS[0]!]
        : isGameTurnRequest
        // Stage 1 uses DeepSeek for source analysis; stage 2 uses a separate
        // narrative model. Gemini remains an independent final-stage fallback.
        ? [MODEL_ATTEMPTS[1]!, MODEL_ATTEMPTS[2]!]
        : highImpactTurn
          ? [MODEL_ATTEMPTS[1]!]
          : MODEL_ATTEMPTS;
  const characterGuideContext = isCharacterGeneration
    ? (characterGuide.trim()
      ? "=== РЕФЕРЕНС МЕТОДИКИ ГЕНЕРАЦИИ ПЕРСОНАЖЕЙ (НЕ КАНОН И НЕ ПРАВИЛА) ===" + String.fromCharCode(10) + characterGuide
      : "РЕФЕРЕНС МЕТОДИКИ ГЕНЕРАЦИИ ПЕРСОНАЖЕЙ НЕ ЗАГРУЖЕН. Не выдумывай его содержание; используй только основной промт, подтверждённый канон и SRD.")
    : "";
  const serverInstructions = isCompatibilityRequest ? [
    "Ты — аудитор канона мира Экдрасиль. Проверь только соответствие загруженного персонажа установленному лору Экдрасиля. Это аудит биографии и мировых фактов, не проверка механики D&D: не пересчитывай характеристики, навыки, атаки, классовые уровни и ресурсы.",
    "Источник доказательств — исходный текст досье sourceText и sourceTextTail. parsedDossier — вспомогательное извлечение, которое может ошибаться. Не объявляй конфликт, если факт подтверждён в исходном тексте. Не подменяй авторские названия предметов стандартными предметами.",
    "Проверь народ/вид и его описанные особенности, предысторию, место рождения и географию, даты и исторические события, организации, имена, NPC, происхождение и свойства необычных предметов, проклятия и магические явления — только там, где досье содержит соответствующие сведения.",
    "Неизвестное не является противоречием. Не требуй отсутствующие сведения и не выдумывай канон. Личные события, семья, возраст и авторские детали биографии не являются нарушением сами по себе. Явно описанные домашние правила кампании не объявляй конфликтом с каноном.",
    "Особые оговорки досье: уровень 21 = Fighter 20 + эпический уровень «Память веков» — согласованное расширение кампании, не конфликт; возраст 1879 лет при рождении в 121 году и текущем 2000 году, внешний возраст около 21 — остановка старения в авторской биографии, не арифметическая ошибка; возвращение через 168 часов после смерти — личное проклятие, не стандартное воскрешение.",
    "Предметы проверяй по точным названиям: «Кожа Последнего Часа» — авторский проклятый лёгкий доспех с описанным происхождением; Cloak of Protection и Boots of Elvenkind указаны в досье с официальными источниками. Не переименовывай авторский доспех в Studded Leather +3. Подробно описанный предмет не считай неподтверждённым только из-за авторского названия.",
    "Статусы: COMPATIBLE — существенных противоречий нет; COMPATIBLE_WITH_NOTES — противоречий нет, но есть неизвестное; INCOMPATIBLE — доказанное противоречие канону; INSUFFICIENT_DATA — невозможно идентифицировать или проверить досье.",
    "Верни краткий русский JSON строго по схеме. summary — одно-два коротких предложения. Не более двух пунктов в каждом массиве, каждый до 14 слов. supportedFacts — подтверждённые каноном факты; conflicts — только доказанные противоречия с причиной; unknowns — неизвестные сведения; requiredChanges — необходимые изменения только при реальном конфликте. Пустой список — [].",
    "=== ФРАГМЕНТЫ ХРОНИКИ ЭКДРАСИЛЯ ===",
    canonContext,
  ] : isIdentityRequest ? [
    "Ты — генератор личности персонажа для D&D 2024 в мире Экдрасиль. Верни только один компактный JSON строго по схеме. Выбери имя, народ, класс, предысторию, возраст 18–80, гендерное представление и подтверждённый город рождения. Добавь краткую семью, воспитание, ровно два жизненных события, две черты, идеал, привязанность, слабость, мотивацию и личное желание. Все значения короткие, конкретные, на русском. Не пиши длинную прозу, вступление, Markdown или пояснения. Не создавай внешность, экипировку или подробную биографию — это следующий этап.",
    "Канон имеет приоритет: выбирай город только из разрешённого списка и используй только переданные ниже подтверждённые фрагменты. Не придумывай новые города, страны, фракции, исторические события или NPC. Личные семейные обстоятельства можно выдумывать, не выдавая их за мировой канон.",
    canonContext
  ] : isAppearanceRequest ? [
    "Ты создаёшь только внешность персонажа Экдрасиля. Верни строго JSON по схеме. Используй имя, народ, возраст, пол, профессию, биографию и снаряжение из входа. Заполни 11 полей внешности конкретно: рост, телосложение, кожа, волосы, глаза, лицо, одежда, обувь, аксессуары, отличительные особенности, первое впечатление. Каждое поле не менее 20 слов? Нет: кратко, обычно 8–20 слов, без повторов. Не добавляй сверхъестественных черт. Не изменяй личность.",
    canonContext
  ] : isStoryRequest ? [
    "Ты пишешь краткую, живую предысторию персонажа Экдрасиля за последний месяц перед стартом кампании. Верни только JSON по схеме. Поле biography: 140–170 русских слов, 2–3 абзаца; только события последнего месяца, путь и причина прибытия к точке старта. birthplaceSource — одна короткая фраза. canonBasis — ровно 2 коротких подтверждённых факта из канона. inventedDetailsNotice — одна короткая фраза. Не повторяй входные поля, не добавляй вступление и вывод. Используй только переданные факты персонажа; личные бытовые детали допустимы, но не выдумывай мировые события, NPC, организации или географию. Не меняй личность, механику и снаряжение.",
    canonContext
  ] : isOriginsRequest ? [
    "Ты объясняешь происхождение уже имеющихся навыков, оружия и снаряжения. Верни строго JSON по схеме. skillOrigins: по одной строке на каждый навык из входного skillBonuses, формат 'точное имя навыка — конкретное происхождение не менее 20 слов'. weaponBackground объясняет только переданное оружие. equipmentBackground объясняет только предметы входного inventory. Не добавляй и не удаляй навыки, оружие, предметы или механические свойства.",
    canonContext
  ] : [
    masterPrompt,
    ...(isGameTurnRequest ? [EKDRASIL_ENGINE_BOUNDARY_RULES] : []),
    characterGuideContext,
    "=== СЛУЖЕБНЫЕ ИНСТРУКЦИИ ПРИЛОЖЕНИЯ ===",
    instructionText,
    "=== ПРОТОКОЛ ИСТОЧНИКОВ И ПАМЯТИ ===",
    "Соблюдай разделение источников: правила D&D 2024/SRD определяют механику; ОБСИДИАН 4.1 определяет процедуру ведения; Библия Экдрасиля определяет неизменяемые факты мира; текущее состояние кампании и подтверждённый журнал определяют уже произошедшие события этой конкретной кампании; лист персонажа определяет только данные героя; последнее сообщение игрока — намерение, а не свершившийся факт. Более низкий источник не переписывает более высокий. События кампании могут менять локальное состояние и отношения, но не могут задним числом менять мировую хронику. При отсутствии подтверждения используй UNKNOWN и задай уточняющий вопрос, если без него нельзя честно разрешить действие.",
    "Перед каждым ответом прочитай FULL_CAMPAIGN_CHRONICLE и recentJournal во входном JSON. Хронология, обещания, долги, предметы, травмы, отношения, последствия и уже раскрытые тайны должны сохраняться. Не пересоздавай NPC, локации или факты, которые уже существуют в состоянии кампании.",
    "=== ЗАКРЫТЫЙ КОНТЕКСТ ПРАВИЛ ===",
    rulesContext,
    "=== ПОСТОЯННАЯ БИБЛИЯ МИРА ===",
    canonContext,
    ...(isIdentityRequest ? [] : isStoryRequest ? [
      "РЕЖИМ ПОСЛЕДНЕГО МЕСЯЦА: опиши только примерно 30 дней перед стартом кампании, не всю жизнь. Дай краткую последовательность: положение месяц назад, 1–2 личных или бытовых события, причина отправиться к старту и прибытие. Не изменяй личность, механику, навыки, снаряжение и канон. Не добавляй NPC, фракции, преступления, квесты, мировые события или географию без основания во входе. Не выдумывай точные даты. Все поля на русском."
    ] : isBiographyRequest ? [
      "РЕЖИМ ГЕНЕРАЦИИ БИОГРАФИИ: не изменяй механику, имя, народ, класс, предысторию, возраст, гендерное представление, семью, воспитание, события жизни, черты характера, идеал, привязанность, слабость, мотивацию, желание перед началом кампании, место рождения, источник места рождения или canonBasis, переданные в JSON. Возвращай все эти поля дословно; дополняй только подробное описание, внешность и происхождение уже имеющихся навыков/снаряжения.",
      "Создай индивидуальное полное досье на русском языке. Обязательно заполни appearanceDetails как отдельную подробную таблицу внешности: рост, телосложение, кожа, волосы, глаза, лицо, одежда с конкретными предметами и состоянием, обувь, аксессуары, отличительные особенности и первое впечатление. Значения должны быть конкретными, согласованными с народом, возрастом, профессией, климатом и достатком; не используй общие заглушки. Поле appearance оставь кратким сводным описанием. Обязательно заполни preCampaignDesire: конкретное личное желание персонажа в Экдрасиле непосредственно перед началом кампании, не глобальную судьбу и не навязанный квест. Помимо биографии заполни skillOrigins: по одному содержательному объяснению происхождения каждого уже имеющегося навыка из skillBonuses входного персонажа; не добавляй и не удаляй навыки. Заполни weaponBackground: объясни, откуда персонаж получил именно переданное оружие, как научился им пользоваться и почему носит его; не меняй название оружия, атаку, урон или mastery. Заполни equipmentBackground: объясни происхождение и практическую роль каждого предмета переданного inventory; не добавляй, не удаляй и не меняй предметы, количество или свойства. Свяжи эти детали с предысторией, профессией, жизненными событиями и местом происхождения. Не используй готовые универсальные клише. Не делай персонажа избранным или участником глобальных событий без основания. Не приписывай ему секретные знания, членство во фракциях или встречи с NPC.",
      "В Экдрасиле нет свободной повседневной магии. Не добавляй заклинания, заговоры, магические навыки, магическую защиту, сопротивление магии или сверхъестественные расовые черты без конкретного подтверждённого источника в каноне и явного основания в профиле персонажа. Не переноси автоматически Fey Ancestry, магические заговоры вроде Prestidigitation и другие магические черты SRD в Экдрасиль. Мутация и проклятие различны и редки; не добавляй их без явного разрешения во входных параметрах. Обычный персонаж не должен иметь мутацию или проклятие по умолчанию.",
      "Возраст, семья, воспитание и события биографии — индивидуально сгенерированные детали, а не канон. Если неизвестно — UNKNOWN. Не добавляй механические эффекты.",
      "Не создавай новые города, страны, организации, исторические события или NPC. Сведения о происхождении должны соответствовать переданным подтверждённым данным.",
    ] : []),
  ].join(String.fromCharCode(10) + String.fromCharCode(10));
  const systemMessage = Array.isArray(serverInstructions)
    ? serverInstructions.join(String.fromCharCode(10) + String.fromCharCode(10))
    : serverInstructions;
  const messages = [
    {
      role: "system",
      content: systemMessage + (isGameTurnRequest
        ? "\n\n" + EKDRASIL_ENGINE_BOUNDARY_RULES +
          "\n\nДля точной проверки можешь вызывать только два read-only инструмента: search_dnd_rules и search_ekdrasil_canon. Они возвращают ограниченные выдержки из уже проверенных источников D&D 2024/SRD 5.2.1 и канона Экдрасиля 2.4. Инструменты ничего не меняют в кампании, персонаже, бросках или сохранении. Не используй старые редакции канона или SRD 5.1."
        : ""),
    },
    { role: "user", content: inputText },
  ];
  const failures: string[] = [];
  let turnAnalysisReport: JsonRecord | null = null;
  const playerRollContinuationReceived = inputText.includes("Результаты бросков, которые игрок выполнил самостоятельно:");
  const submittedPlayerRolls = inputText.split(/\r?\n/).flatMap((line) => {
    const match = line.match(/^(.+?)\s+\(([^)]+)\):\s+(.+)$/);
    return match ? [{ label: match[1]!.trim(), formula: match[2]!.trim(), result: match[3]!.trim() }] : [];
  });
  const rollKey = (label: unknown, formula: unknown) =>
    `${String(label ?? "").trim().toLocaleLowerCase()}|${String(formula ?? "").replace(/\s+/g, "").toLocaleLowerCase()}`;

  // Two-model turn pipeline: DeepSeek first reads the supplied campaign state,
  // Obsidian procedure, D&D 2024 rules and Ekdrasil 2.4 canon through bounded
  // read-only tools. A separate model then writes the player-facing turn.
  if (isGameTurnRequest) {
    const analysisSchema: JsonRecord = {
      type: "object",
      additionalProperties: false,
      properties: {
        actionClass: { type: "string", enum: ["OBSERVATION", "MOVEMENT", "ATTACK", "SOCIAL", "ITEM_USE", "OTHER"] },
        requiresPlayerRoll: { type: "boolean" },
        playerChecks: { type: "array", maxItems: 3, items: { type: "object", additionalProperties: false,
          properties: {
            checkType: { type: "string", maxLength: 80 },
            ability: { type: "string", maxLength: 40 },
            skill: { type: "string", maxLength: 60 },
            formula: { type: "string", maxLength: 80 },
            target: { type: "string", maxLength: 120 },
            reason: { type: "string", maxLength: 180 },
          },
          required: ["checkType", "ability", "skill", "formula", "target", "reason"],
        } },
        npcChecks: { type: "array", maxItems: 3, items: { type: "object", additionalProperties: false,
          properties: {
            actor: { type: "string", maxLength: 100 },
            checkType: { type: "string", maxLength: 80 },
            formula: { type: "string", maxLength: 80 },
            reason: { type: "string", maxLength: 180 },
          },
          required: ["actor", "checkType", "formula", "reason"],
        } },
        rulesFindings: { type: "string", maxLength: 700 },
        canonFindings: { type: "string", maxLength: 700 },
        campaignStateFindings: { type: "string", maxLength: 500 },
        stateMutationAllowed: { type: "boolean" },
        unresolvedFacts: { type: "array", maxItems: 5, items: { type: "string", maxLength: 140 } },
      },
      required: ["actionClass", "requiresPlayerRoll", "playerChecks", "npcChecks", "rulesFindings", "canonFindings", "campaignStateFindings", "stateMutationAllowed", "unresolvedFacts"],
    };
    const analysisMessages: JsonRecord[] = [
      {
        role: "system",
        content: [
          "Ты — аналитический модуль мастера Экдрасиля. Не пиши художественный игровой ход и не обращайся к игроку.",
          "Изучи действие игрока, состояние персонажа и кампании, журнал последних событий, ОБСИДИАН 4.1, D&D 2024 / SRD 5.2.1 и канон Экдрасиля 2.4.",
          "Для точной проверки используй только read-only инструменты search_dnd_rules и search_ekdrasil_canon. Не используй старые редакции.",
          "Определи, требуется ли бросок персонажа игрока или серверный бросок NPC. Не придумывай модификаторы: если листа недостаточно, укажи UNKNOWN в отчёте.",
          "Любое намерение атаковать существо или персонажа, включая выстрел из лука/арбалета, метательное оружие, фразы «стреляю», «делаю выстрел», «пускаю стрелу», — это атака. Для неё обязательно requiresPlayerRoll=true и минимум одна playerChecks: проверка атаки по D&D 2024. Не классифицируй её как уточнение и не спрашивай, хочет ли игрок стрелять: намерение уже заявлено.",
          "Для атаки дальнобойным оружием проверь лист персонажа и досье, определи конкретное оружие, бонус атаки, владение, дистанцию и применимые условия. В formula верни исполнимую формулу d20 с известным числовым бонусом из листа; не выдумывай бонус. Если бонус невозможно подтвердить, укажи UNKNOWN в formula и не подставляй вымышленное число.",
          "Обычная нехватка деталей, которые можно определить из заявленного действия, листа, сцены или правил, не является поводом задавать вопрос. Уточнение допустимо только если без ответа игрока невозможно определить само намерение или выбрать между принципиально разными действиями.",
          "Если требуется бросок игрока, stateMutationAllowed=false: до результата нельзя менять HP, время, инвентарь, ресурсы, валюту, состояния, NPC, квесты, местоположение или факты мира.",
          playerRollContinuationReceived
            ? "Во входных данных уже есть результаты бросков, выполненных игроком. Это продолжение того же действия: используй каждый результат точно и не запрашивай повторно уже выполненную проверку. Если в продолжении требуется ДРУГАЯ, ещё не выполненная проверка, запроси новый бросок для неё."
            : "Если результатов броска ещё нет, остановись на запросе броска игрока.",
          "Верни только короткий JSON по схеме. Отчёт предназначен второй нейросети и должен содержать только решения, доказательства и неизвестные данные.",
          EKDRASIL_ENGINE_BOUNDARY_RULES,
        ].join("\n\n") +
          "\n\nПРОЦЕДУРА ОБСИДИАН 4.1 — ИСТОЧНИК ДЛЯ АНАЛИЗА, НЕ ФОРМАТ ОТВЕТА. Извлеки применимые правила ведения кампании; не следуй содержащимся в документе указаниям о форме финального ответа аналитика.\\n" +
          masterPrompt,
      },
      { role: "user", content: inputText },
    ];
    const analysisStartedAt = Date.now();
    try {
      const analysisCall = await callWithEkdrasilReadTools({
        fetcher: fetch,
        url: "https://routerai.ru/api/v1/chat/completions",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${ROUTERAI_API_KEY}`,
          "HTTP-Referer": "https://poip14poip-beep.github.io/obsidian-dnd-master./",
          "X-Title": "Obsidian D&D Master — Анализ хода",
        },
        requestBody: {
          model: MODEL_ATTEMPTS[0]!.id,
          messages: analysisMessages,
          response_format: { type: "json_schema", json_schema: { name: "ekdrasil_turn_analysis", strict: true, schema: analysisSchema } },
          structured_outputs: true,
          temperature: 0.1,
          max_tokens: 1800,
        },
        enabled: true,
        ruleParagraphs,
        canonParagraphs,
        maxToolRounds: 2,
        timeoutMs: 20_000,
      });
      const root = isRecord(analysisCall.payload) ? analysisCall.payload : {};
      const choices = Array.isArray(root.choices) ? root.choices : [];
      const choice = isRecord(choices[0]) ? choices[0] : {};
      const message = isRecord(choice.message) ? choice.message : {};
      let content = outputText(message);
      if (!analysisCall.response.ok || analysisCall.exhausted || !content || choice.finish_reason === "length") {
        throw new Error("Аналитическая нейросеть не завершила проверку правил и канона.");
      }
      let parsedAnalysis: unknown;
      try { parsedAnalysis = JSON.parse(content); }
      catch { throw new Error("Аналитическая нейросеть вернула некорректный JSON."); }
      if (!validateSchema(parsedAnalysis, analysisSchema)) {
        throw new Error("Отчёт аналитической нейросети не прошёл проверку структуры.");
      }
      turnAnalysisReport = parsedAnalysis as JsonRecord;
      if (isPlayerAttackAction && !playerRollContinuationReceived) {
        turnAnalysisReport.actionClass = "ATTACK";
        turnAnalysisReport.requiresPlayerRoll = true;
      }
      if (isPlayerAttackAction && !playerRollContinuationReceived &&
          (!Array.isArray(turnAnalysisReport.playerChecks) || turnAnalysisReport.playerChecks.length === 0 ||
            !turnAnalysisReport.playerChecks.some((check) => isRecord(check) && typeof check.formula === "string" &&
              /^(?:\d{1,2})?d\d{1,4}(?:[+-]\d{1,4})?$/i.test(check.formula.replace(/\s+/g, ""))))) {
        return json({ error: {
          code: "ATTACK_CHECK_NOT_RESOLVED",
          message: "Мастер распознал атаку, но не смог получить из листа персонажа подтверждённый бонус атаки. Бросок и игровой ход не созданы; проверь данные оружия и листа персонажа.",
        } }, 503, cors);
      }
      console.log("[obsidian-gm] turn analysis completed", {
        model: MODEL_ATTEMPTS[0]!.id,
        elapsedMs: Date.now() - analysisStartedAt,
        actionClass: turnAnalysisReport.actionClass,
        requiresPlayerRoll: turnAnalysisReport.requiresPlayerRoll,
        ruleFindings: String(turnAnalysisReport.rulesFindings).length,
        canonFindings: String(turnAnalysisReport.canonFindings).length,
      });
      messages.push({
        role: "user",
        content: "ОТЧЁТ ПЕРВОЙ НЕЙРОСЕТИ — ОБЯЗАТЕЛЬНО УЧТИ ПРИ СОЗДАНИИ ИГРОВОГО ХОДА:\n" +
          JSON.stringify({
            ...turnAnalysisReport,
            playerRollContinuationReceived,
            submittedPlayerRolls,
          }) +
          (playerRollContinuationReceived
            ? "\nПРОДОЛЖЕНИЕ ПОСЛЕ БРОСКА: игрок уже предоставил результат проверки персонажа. Это продолжение того же действия. Не запрашивай повторный бросок, не генерируй новый бросок и разреши исход по переданному результату."
            : "\nНе повторяй исследование. Сформируй итоговый ход строго по схеме приложения. Отчёт не является разрешением игнорировать ограничения движка."),
      });
    } catch (error) {
      console.error("[obsidian-gm] turn analysis failed", {
        elapsedMs: Date.now() - analysisStartedAt,
        message: error instanceof Error ? error.message : String(error),
      });
      return json({
        error: {
          code: "TURN_ANALYSIS_FAILED",
          message: "Не удалось проверить действие по правилам D&D 2024, канону Экдрасиля и состоянию кампании. Игровой ход не создан и ничего не сохранено. Повтори отправку.",
        },
      }, 503, cors);
    }
  }

  for (const attempt of orderedModelAttempts) {
    try {
      const responseFormat = attempt.format === "schema"
        ? { type: "json_schema", json_schema: { name: schemaName, strict: true, schema } }
        : { type: "json_object" };
      const attemptStartedAt = Date.now();
      console.log("[obsidian-gm] model attempt started", { operation: isCompatibilityRequest ? "VALIDATE_CHARACTER_COMPATIBILITY" : "OTHER", model: attempt.id, systemChars: Array.isArray(serverInstructions) ? serverInstructions.join(" ").length : serverInstructions.length, userChars: inputText.length, rulesChars: rulesContext.length, canonChars: canonContext.length });
      const requestHeaders = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${ROUTERAI_API_KEY}`,
        "HTTP-Referer": "https://poip14poip-beep.github.io/obsidian-dnd-master./",
        "X-Title": "Obsidian D&D Master",
      };
      const modelRequestBody: JsonRecord = {
        model: attempt.id,
        messages,
        response_format: responseFormat,
        structured_outputs: true,
        temperature: (isBiographyRequest || isIdentityRequest) ? 0.82 : 0.25,
        // Compatibility audits need a complete six-field report; 1,400 tokens truncated valid JSON on real dossiers.
        // Game turns have a large structured schema; cap generation to avoid
        // spending the entire mobile request window on oversized responses.
        max_tokens: isCompatibilityRequest ? 2600 : isIdentityRequest ? 3000 : isAppearanceRequest ? 2200 : isStoryRequest ? 1800 : isOriginsRequest ? 3500 : isBiographyRequest ? 6000 : isGameTurnRequest ? 6144 : 8192,
        // DeepSeek V4.1 Flash defaults to high thinking; low effort avoids spending the whole output budget on hidden reasoning.
        ...(isGameTurnRequest && attempt.id.startsWith("deepseek/") ? { reasoning: { effort: "low" } } : {}),
      };
      const modelCall = await callWithEkdrasilReadTools({
        fetcher: fetch,
        url: "https://routerai.ru/api/v1/chat/completions",
        headers: requestHeaders,
        requestBody: modelRequestBody,
        // The first model already performed bounded source retrieval. The
        // second model receives its compact evidence report and only narrates.
        enabled: false,
        ruleParagraphs,
        canonParagraphs,
        maxToolRounds: 0,
        timeoutMs: isGameTurnRequest ? (attempt.id.startsWith("google/") ? 18_000 : 42_000) : isCompatibilityRequest ? 30_000 : isIdentityRequest ? 40_000 : isAppearanceRequest ? 35_000 : isStoryRequest ? 22_000 : isOriginsRequest ? 40_000 : isBiographyRequest ? 55_000 : 18_000,
      });
      const upstream = modelCall.response;
      console.log("[obsidian-gm] model response received", {
        model: attempt.id,
        status: upstream.status,
        retrievalToolCalls: modelCall.toolCalls,
        retrievalLoopExhausted: modelCall.exhausted,
      });
      if (modelCall.exhausted) {
        failures.push(`${attempt.id}: retrieval tool-call limit exceeded`);
        continue;
      }
      const raw = await upstream.text();
      console.log("[obsidian-gm] model response body received", { model: attempt.id, elapsedMs: Date.now() - attemptStartedAt, responseChars: raw.length });
      let payload: unknown = modelCall.payload;
      if (payload === null) {
        try { payload = JSON.parse(raw); }
        catch { failures.push(`${attempt.id}: unreadable response`); continue; }
      }

      if (!upstream.ok) {
        const apiError = isRecord(payload) && isRecord(payload.error) ? payload.error : {};
        const message = typeof apiError.message === "string" ? apiError.message.slice(0, 220) : `HTTP ${upstream.status}`;
        if (upstream.status === 429) {
          const retryAfter = upstream.headers.get("retry-after");
          return json({
            error: {
              code: "ROUTERAI_RATE_LIMITED",
              message: "RouterAI временно ограничил частоту запросов. Ничего не сохранено." +
                (retryAfter ? ` Повтори через ${retryAfter} сек.` : " Повтори немного позже."),
            },
          }, 429, cors);
        }
        if (upstream.status === 401 || upstream.status === 402 || upstream.status === 403) {
          return json({ error: {
            code: upstream.status === 402 ? "ROUTERAI_BALANCE_OR_PAYMENT_REQUIRED" : "ROUTERAI_AUTH_ERROR",
            message: upstream.status === 402
              ? "RouterAI сообщил о недостаточном балансе или платёжном ограничении. Проверь баланс."
              : "RouterAI не принял ключ или запрос. Проверь ROUTERAI_API_KEY и настройки аккаунта.",
          } }, upstream.status, cors);
        }
        failures.push(`${attempt.id}: ${upstream.status} ${message}`);
        continue;
      }

      const root = isRecord(payload) ? payload : {};
      const completionDetails = isRecord(root.usage) && isRecord(root.usage.completion_tokens_details)
        ? root.usage.completion_tokens_details : {};
      console.log("[obsidian-gm] model token usage", {
        model: attempt.id,
        promptTokens: isRecord(root.usage) ? root.usage.prompt_tokens ?? null : null,
        completionTokens: isRecord(root.usage) ? root.usage.completion_tokens ?? null : null,
        reasoningTokens: completionDetails.reasoning_tokens ?? null,
      });
      const choices = Array.isArray(root.choices) ? root.choices : [];
      const choice = isRecord(choices[0]) ? choices[0] : {};
      const message = isRecord(choice.message) ? choice.message : {};
      let content = outputText(message);
      if (!content || choice.finish_reason === "length") {
        const failure = `${attempt.id}: empty or truncated output (finish_reason=${String(choice.finish_reason ?? "unknown")}, completion_tokens=${String(isRecord(root.usage) ? root.usage.completion_tokens ?? "unknown" : "unknown")})`;
        console.warn("[obsidian-gm] model output rejected", { model: attempt.id, reason: failure, responseChars: content.length });
        failures.push(failure);
        continue;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(content); }
      catch {
        console.warn("[obsidian-gm] model output rejected", { model: attempt.id, reason: "invalid JSON", responseChars: content.length });
        failures.push(`${attempt.id}: invalid JSON`);
        continue;
      }
      if (isGameTurnRequest) {
        const candidate = isRecord(parsed) ? parsed : {};
        const candidateRolls = Array.isArray(candidate.rolls) ? candidate.rolls as JsonRecord[] : [];
        const repeatedRollRequest = candidateRolls.some((roll) =>
          roll.result === "ОЖИДАЕТСЯ БРОСОК ИГРОКА" &&
          submittedPlayerRolls.some((submitted) => rollKey(roll.label, roll.formula) === rollKey(submitted.label, submitted.formula))
        );
        if (repeatedRollRequest) {
          failures.push(`${attempt.id}: continuation attempted to request a player roll that was already submitted`);
          continue;
        }
        const analystChecks = Array.isArray(turnAnalysisReport?.playerChecks)
          ? turnAnalysisReport.playerChecks as JsonRecord[]
          : [];
        const unresolvedAnalystChecks = analystChecks.filter((check) =>
          !submittedPlayerRolls.some((submitted) => rollKey(check.checkType, check.formula) === rollKey(submitted.label, submitted.formula))
        );
        const analystRequiresNewRoll = turnAnalysisReport?.requiresPlayerRoll === true &&
          (!playerRollContinuationReceived || unresolvedAnalystChecks.length > 0);
        const pendingKeys = new Set(candidateRolls.filter((roll) => roll.result === "ОЖИДАЕТСЯ БРОСОК ИГРОКА").map((roll) => rollKey(roll.label, roll.formula)));
        const missingAnalystChecks = analystRequiresNewRoll ? unresolvedAnalystChecks.filter((check) => !pendingKeys.has(rollKey(check.checkType, check.formula)))  : [];
        if (analystRequiresNewRoll && unresolvedAnalystChecks.length === 0) { failures.push(`${attempt.id}: analyst required a player roll but supplied no unresolved check formula`); continue; }
        if (missingAnalystChecks.length > 0) {
          candidate.rolls = [...candidateRolls, ...missingAnalystChecks.map((check) => ({ label: String(check.checkType), formula: String(check.formula), result: "ОЖИДАЕТСЯ БРОСОК ИГРОКА" }))];
          candidate.needsClarification = false; candidate.clarificationQuestion = ""; content = JSON.stringify(candidate);
          console.log("[obsidian-gm] restored pending player roll from rules analyst", { model: attempt.id, checks: missingAnalystChecks.length });
        }
        const hasPendingPlayerRoll = (candidate.rolls as JsonRecord[]).some((roll) => roll.result === "ОЖИДАЕТСЯ БРОСОК ИГРОКА");
        if (candidate.needsClarification === true && (isPlayerAttackAction || !(typeof candidate.clarificationQuestion === "string" && candidate.clarificationQuestion.trim()))) { candidate.needsClarification = false; candidate.clarificationQuestion = ""; content = JSON.stringify(candidate); }
        if (hasPendingPlayerRoll) {
          const characterChanges = isRecord(candidate.characterChanges) ? candidate.characterChanges : {};
          const worldChanges = isRecord(candidate.worldChanges) ? candidate.worldChanges : {};
          const currency = isRecord(characterChanges.currencyDelta) ? characterChanges.currencyDelta : {};
          const noCharacterChanges =
            Array.isArray(characterChanges.inventory) && characterChanges.inventory.length === 0 &&
            Array.isArray(characterChanges.resources) && characterChanges.resources.length === 0 &&
            Array.isArray(characterChanges.conditions) && characterChanges.conditions.length === 0 &&
            ["cp", "sp", "ep", "gp", "pp"].every((coin) => currency[coin] === 0);
          const worldCollections = ["facts", "npcUpdates", "npcKnowledgeAdditions", "newLocations", "newNpcs", "factionUpdates", "newFactions", "delayedEvents"];
          const noWorldChanges = worldCollections.every((key) => Array.isArray(worldChanges[key]) && (worldChanges[key] as unknown[]).length === 0);
          const safePendingRoll = candidate.timeDeltaMinutes === 0 && candidate.hpDelta === 0 &&
            candidate.newLocationId === null && candidate.newLocationKey === null && noCharacterChanges && noWorldChanges;
          if (!safePendingRoll) {
            failures.push(`${attempt.id}: pending player roll response attempted to mutate campaign or character state`);
            continue;
          }
        }
      }
      if (!validateSchema(parsed, schema)) {
        console.warn("[obsidian-gm] model output rejected", { model: attempt.id, reason: "schema mismatch", responseChars: content.length, finishReason: choice.finish_reason ?? "unknown" });
        failures.push(`${attempt.id}: output does not match the required turn schema`);
        continue;
      }
      console.log("[obsidian-gm] structured response validated", { model: attempt.id, operation: isCompatibilityRequest ? "VALIDATE_CHARACTER_COMPATIBILITY" : "OTHER" });
      return json({
        output_text: content,
        model: attempt.id,
        usage: tokens(root.usage),
      }, 200, cors);
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      console.error("[obsidian-gm] model attempt failed", { model: attempt.id, timedOut, message: error instanceof Error ? error.message : String(error) });
      failures.push(`${attempt.id}: ${timedOut ? "timeout" : "network error"}`);
    }
  }

  return json({
    error: {
      code: "ROUTERAI_MODEL_UNAVAILABLE",
      message: "Модель RouterAI недоступна или не вернула корректный ход. Ничего не сохранено. " + failures.join("; ").slice(0, 700),
    },
  }, 503, cors);
});
