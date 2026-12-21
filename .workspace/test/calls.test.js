#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");
const { resolveWeb } = require("./helpers/web-source");
const read = (file) => fs.readFileSync(resolveWeb(root, file), "utf8");
const service = read("server/services/calling.lua");
const repository = read("server/repositories/calls.lua");
const moduleSource = read("server/modules/call_callbacks.lua");
const migration = read("server/schema.lua");
const client = read("client/calls.lua");
const voice = read("client/integrations/voice.lua");
const serverVoice = read("server/integrations/voice.lua");

for (const status of ["ringing", "active", "ended", "rejected", "missed", "cancelled"]) {
  assert.match(migration, new RegExp(`['\"]${status}['\"]`), `migration must support ${status}`);
}

assert.match(service, /Permissions\.requireDevice\(source\)/, "calls must derive identity from QBCore source");
assert.match(service, /device\.id\s*~=/, "accept/reject must verify the callee");
assert.match(service, /participant\(call, deviceId\)/, "mutations must verify call membership");
assert.match(service, /KoraPhone\.After\(ringTimeoutMs/, "ringing calls need a server timeout");
assert.match(service, /Calling\.callByDevice\[caller\.id\]/, "caller concurrency must be guarded");
assert.match(service, /Calling\.callByDevice\[callee\.id\]/, "callee concurrency must be guarded");
assert.match(service, /Repositories\.Phones\.findByNumber/, "callee must resolve from an owned phone number");
assert.match(service, /Blocks\.isEitherBlocked/, "blocked devices must not call each other");
assert.match(service, /Repositories\.Calls\.transition/, "state changes must be persisted conditionally");
assert.match(repository, /WHERE id = \? AND status IN/, "database transition must be compare-and-set");
assert.match(moduleSource, /RateLimits\.consume/, "call entry points must be rate limited");
assert.match(moduleSource, /local requestSource = source/, "network events must use the FiveM event source");
assert.doesNotMatch(service, /payload\.(?:citizenId|deviceId|source)/, "client identity fields must not be trusted");

assert.match(client, /current\.id ~= call\.id/, "client must ignore cross-call state injection");
assert.match(client, /Voice\.Leave\(\)/, "call end must leave voice routing");
assert.match(voice, /exports\.kora_voice\.getCallChannel/, "client voice reads call state from kora_voice");
assert.doesNotMatch(voice, /GetResourceState|pma-voice/, "kora_voice is a hard dependency, no detection");
assert.doesNotMatch(client, /Voice\.Join/, "clients must not assign themselves to call channels");
assert.match(service, /Integrations\.Voice\.join/, "the server must assign voice call membership");
assert.match(service, /Integrations\.Voice\.leave/, "the server must remove voice call membership");
assert.match(serverVoice, /exports\.kora_voice\.setPlayerCall/, "voice assignment must use the kora_voice trusted server export");
assert.match(serverVoice, /exports\.kora_voice\.removePlayerFromCall/, "voice cleanup must use the kora_voice trusted server export");
assert.doesNotMatch(serverVoice, /pma-voice/, "voice must not use pma-voice exports");
assert.doesNotMatch(voice, /MumbleSetPlayerMuted/, "call mute must not misuse receive-side player muting");
assert.match(voice, /exports\.kora_voice\.setCallMuted/, "call mute uses the kora_voice call-only mute export");
assert.doesNotMatch(voice, /CALL_MUTE_UNSUPPORTED/, "mute is supported through kora_voice");

console.log("PASS calls: server authority, persistence, routing and cleanup contracts verified");

// Execute the actual Lua service/repositories with controlled yielding SQL.
const { execFileSync } = require("node:child_process");
// shared/routes.json rendered as a Lua table: the Lua harness has no JSON decoder.
const luaRoutes = "{" + JSON.parse(fs.readFileSync(path.join(root, "shared/routes.json"), "utf8"))
  .map(r => `{ nui = ${JSON.stringify(r.nui)}, server = ${JSON.stringify(r.server)}, rate = ${JSON.stringify(r.rate)}, app = ${r.app === null ? "nil" : JSON.stringify(r.app)} }`).join(",") + "}";
const callingRegression = String.raw`local root = assert(arg[1], 'supply the phone resource root')
local checks = 0
local function equal(actual, expected, message)
    assert(actual == expected, (message or 'value') .. ': expected ' .. tostring(expected) .. ', got ' .. tostring(actual))
    checks = checks + 1
end
local function count(values)
    local n = 0
    for _ in pairs(values) do n = n + 1 end
    return n
end

local function host()
    local state = { pending = {}, rows = {}, events = {}, timers = {}, callbacks = {}, handlers = {}, voice = {}, pause = nil }
    KoraPhone = {}
    dofile(root .. '/.workspace/test/config_shim.lua')
    dofile(root .. '/config/shared.lua')
    dofile(root .. '/config/handsets.lua')
    dofile(root .. '/config/server.lua')
    dofile(root .. '/shared/constants.lua')
    dofile(root .. '/shared/validation.lua')
    local devices, byNumber, players = {}, {}, {}
    for i = 1, 4 do
        local citizenId, number = 'character-' .. i, '555000000' .. i
        devices[citizenId] = { id = i, ownerCitizenId = citizenId, phoneNumber = number, isActive = 1, cellular = true }
        byNumber[number] = devices[citizenId]
        players[i] = { PlayerData = { source = i, citizenid = citizenId }, Functions = { GetItemByName = function() return { name = 'phone' } end } }
    end
    local core = { Functions = {
        GetPlayer = function(source) return players[source] end,
        CreateCallback = function(name, fn) state.callbacks[name] = fn end,
    } }
    -- The session check asks the handset layer which device a player currently carries.
    KoraPhone.Handsets = { selected = {}, clearReset = function() end, locked = function(source, fn, payload) return fn(source, payload) end, current = function(source)
        local player = players[source]
        return player and devices[player.PlayerData.citizenid] or nil
    end }
    GetCurrentResourceName = function() return 'kora_phone-stevie' end
    GetNumResourceMetadata = function() return 0 end
    GetGameTimer = function() return 60000 end
    CreateThread = function() end
    Wait = function() error('unexpected startup thread') end
    SetTimeout = function(ms, fn) state.timers[#state.timers + 1] = { ms = ms, fn = fn } end
    TriggerClientEvent = function(name, source, ...) state.events[#state.events + 1] = { name = name, source = source, args = table.pack(...) } end
    AddEventHandler = function(name, fn)
        state.handlers[name] = state.handlers[name] or {}
        table.insert(state.handlers[name], fn)
    end
    RegisterNetEvent = function() end
    local voice = {
        setPlayerCall = function(_, source, channel) state.voice[#state.voice + 1] = { 'join', source, channel }; return true end,
        removePlayerFromCall = function(_, source, channel) state.voice[#state.voice + 1] = { 'leave', source, channel }; return true end,
    }
    exports = { kora_core = {
        getPlayer = function(_, src) return players[src] and players[src].PlayerData end,
        -- Mirrors kora_core: path is an array of keys; a plain string path finds nothing.
        getPlayerData = function(_, src, path)
            local node = players[src] and players[src].PlayerData
            if path == nil then return node end
            for i = 1, #path do
                if type(node) ~= 'table' then return nil end
                node = node[path[i]]
            end
            return node
        end,
        hasItem = function(_, src) return players[src] ~= nil end,
        getItemByName = function(_, src) return players[src] and { name = 'phone' } end,
        createCallback = function(_, name, fn) state.callbacks[name] = fn end,
    }, kora_voice = voice }
    promise = { new = function()
        local p = {}
        p.resolve = function(_, value) p.done, p.value = true, value end
        p.reject = function(_, err) p.done, p.err = true, err end
        return p
    end }
    Citizen = { Await = function(p)
        if not p.done then coroutine.yield(p) end
        assert(p.done, 'resume only after controlled SQL completion')
        if p.err then error(p.err, 0) end
        return p.value
    end }
    local function sql(method, query, params, cb)
        local phase
        if query:find('WHERE owner_citizenid', 1, true) then phase = 'caller'
        elseif query:find('WHERE phone_number', 1, true) or query:find('WHERE s.phone_number', 1, true) then phase = 'lookup'
        elseif query:find('phone_blocks', 1, true) then phase = 'block'
        elseif query:find('INSERT INTO phone_calls', 1, true) then phase = 'create'
        elseif query:find('UPDATE phone_calls SET status', 1, true) then phase = 'transition'
        else error('unexpected SQL: ' .. query) end
        local function complete(value, err)
            if err then cb(nil, err); return end
            if phase == 'caller' then value = devices[params[1]]
            elseif phase == 'lookup' then value = byNumber[params[1]]
            elseif phase == 'block' then value = 0
            elseif phase == 'create' then
                value = value == nil and 1 or value
                if value == 1 then state.rows[params[1]] = { status = 'ringing' } end
            elseif phase == 'transition' then
                local row = state.rows[params[2]]
                -- Terminal transitions include an ended_reason parameter before the ID.
                if not row then row = state.rows[params[3]] end
                value = value == nil and (row and 1 or 0) or value
                if row and value > 0 then row.status = params[1] end
            end
            cb(value)
        end
        if state.pause == phase then
            state.pause = nil
            state.pending[#state.pending + 1] = { phase = phase, complete = complete, params = params }
        else complete() end
    end
    Kora = Kora or {}
    -- Routes register through Kora.callback; the harness keeps the old (source, reply, payload) call shape.
    Kora.callback = { register = function(name, fn)
        state.callbacks[name] = function(source, reply, payload) reply(fn(source, payload)) end
    end }
    Kora.logging = { event = function(event, _, fields)
        if os.getenv('KORA_TEST_LOG') and fields.level == 'error' then
            io.stderr:write(('phone log %s: %s %s\n'):format(event, fields.message, tostring(fields.error or '')))
        end
    end }
    LoadResourceFile = function() return 'routes' end
    json = { decode = function() return ${luaRoutes} end }
    Kora.sql = {}
    for _, method in ipairs({ 'single', 'scalar', 'update' }) do
        Kora.sql[method] = function(query, params)
            local p = promise.new()
            sql(method, query, params, function(value, err) if err then p:reject(err) else p:resolve(value) end end)
            return Citizen.Await(p)
        end
    end
    for _, file in ipairs({ 'server/integrations/database.lua', 'server/integrations/kora_core.lua', 'server/repositories/phones.lua', 'server/repositories/blocks.lua',
        'server/repositories/calls.lua', 'server/services/phone.lua', 'server/rate_limits.lua', 'server/permissions.lua',
        'server/sessions.lua', 'server/integrations/voice.lua', 'server/services/calling.lua' }) do dofile(root .. '/' .. file) end
    -- kora_core.lua defines After over Kora.timers; this harness has no kora_lib, so it drives the same queue as SetTimeout.
    KoraPhone.After = function(ms, fn) SetTimeout(ms, fn) end
    local file = assert(io.open(root .. '/server/callbacks.lua')); local callbackSource = file:read('*a'); file:close()
    -- Use the real protected dispatcher, without registering unrelated phone services.
    local boundary = assert(callbackSource:find('local bind = Routes.handle', 1, true))
    assert(load(callbackSource:sub(1, boundary - 1), '@server/callbacks.lua'))()
    dofile(root .. '/server/modules/call_callbacks.lua')
    for i = 1, 4 do KoraPhone.Sessions.open(i, devices['character-' .. i]) end
    local mainFile = assert(io.open(root .. '/server/main.lua')); local mainSource = mainFile:read('*a'); mainFile:close()
    local unloadStart = assert(mainSource:find("AddEventHandler('kora_core:server:playerUnloaded'", 1, true))
    local unloadEnd = assert(mainSource:find('\nend)', unloadStart, true))
    assert(load(mainSource:sub(unloadStart, unloadEnd + 4), '@server/main.lua:unload'))()
    function state.retire(src, dropped)
        if dropped then
            local previous = source; source = src
            for _, fn in ipairs(state.handlers.playerDropped) do fn() end
            source = previous
        else
            for _, fn in ipairs(state.handlers['kora_core:server:playerUnloaded']) do fn(src) end
        end
        -- Core logout removes its character after local unload handlers finish.
        players[src] = nil
    end
    function state.reopen(src, id)
        local device = devices['character-' .. id]
        players[src] = { PlayerData = { source = src, citizenid = device.ownerCitizenId }, Functions = { GetItemByName = function() return { name = 'phone' } end } }
        KoraPhone.Sessions.open(src, device)
    end
    state.calling = KoraPhone.Services.Calling
    function state.request(name, source, payload)
        local response
        local thread = coroutine.create(function()
            state.callbacks['kora_phone:server:calls:' .. name](source, function(...) response = table.pack(...) end, payload)
        end)
        local ok, err = coroutine.resume(thread); assert(ok, err)
        return { thread = thread, result = function() return response and response[1] end, arity = function() return response and response.n end }
    end
    function state.complete(request, value, err, allowPending)
        local pending = table.remove(state.pending, 1); assert(pending, 'SQL must be pending')
        pending.complete(value, err)
        local ok, result = coroutine.resume(request.thread); assert(ok, result)
        if not allowPending then equal(coroutine.status(request.thread), 'dead', 'settled request') end
    end
    return state
end

-- A request whose session moved mid-flight is refused either by the service (CONFLICT) or by the gateway's
-- session-moved guard (FORBIDDEN); the side-effect checks that follow prove nothing was published.
local function retired(response, message)
    equal(response.ok, false, message)
    assert(response.error.code == 'CONFLICT' or response.error.code == 'FORBIDDEN', message .. ': got ' .. tostring(response.error.code))
    checks = checks + 1
end

local function conflict(response, message)
    equal(response.ok, false, message)
    equal(response.error.code, 'CONFLICT', message)
end
-- When a participant's session disappears mid-request, the gateway's session-changed guard answers
-- FORBIDDEN before the service can answer CONFLICT. Either way the start is refused; the callers of this
-- helper assert separately that no call was published.
local function sessionRefused(response, message)
    equal(response.ok, false, message)
    assert(response.error.code == 'CONFLICT' or response.error.code == 'FORBIDDEN', message .. ': ' .. tostring(response.error.code))
end

for _, second in ipairs({ { 1, '5550000003' }, { 3, '5550000002' }, { 2, '5550000001' } }) do
    local h = host(); h.pause = 'create'
    local first = h.request('start', 1, { to = '5550000002' })
    equal(coroutine.status(first.thread), 'suspended')
    equal(count(h.calling.activeById), 0, 'publish only after insert')
    equal(#h.events, 0, 'no early call event')
    equal(#h.timers, 0, 'no early ring timeout')
    local next = h.request('start', second[1], { to = second[2] })
    conflict(next.result(), 'pending insert reserves both participants')
    h.complete(first)
    equal(first.result().ok, true)
    equal(first.arity(), 1)
    equal(count(h.calling.activeById), 1)
    equal(h.calling.callByDevice[1], first.result().data.id)
    equal(h.calling.callByDevice[2], first.result().data.id)
    equal(count(h.rows), 1)
    equal(#h.events, 2)
    equal(h.timers[1].ms, 30000)
end

for _, phase in ipairs({ 'lookup', 'block' }) do
    local h = host(); h.pause = phase
    local first = h.request('start', 1, { to = '5550000002' })
    local second = h.request('start', 1, { to = '5550000003' })
    equal(second.result().ok, true)
    h.complete(first)
    conflict(first.result(), 'recheck caller after yielding reads')
    equal(count(h.calling.activeById), 1)
    equal(count(h.rows), 1)
    equal(#h.events, 2)
end

for _, failure in ipairs({ 'false', 'error' }) do
    local h = host(); h.pause = 'create'
    local request = h.request('start', 1, { to = '5550000002' })
    if failure == 'error' then h.complete(request, nil, 'controlled create failure') else h.complete(request, 0) end
    equal(request.result().ok, false)
    equal(request.result().error.code, 'INTERNAL_ERROR')
    equal(request.arity(), 1, 'outer protected callback error transport')
    equal(request.result().error.message, failure == 'error' and 'Request failed' or 'Unable to create call')
    equal(h.calling.callByDevice[1], nil, 'failed creation releases caller')
    equal(h.calling.callByDevice[2], nil, 'failed creation releases callee')
    equal(count(h.calling.activeById), 0)
    equal(#h.events, 0)
    equal(#h.timers, 0)
    equal(h.request('start', 1, { to = '5550000002' }).result().ok, true, 'retry after failure')
end

local h = host()
local started = h.request('start', 1, { to = '555-000-0002', deviceId = 4, source = 4 }).result()
equal(started.ok, true)
equal(started.data.direction, 'outgoing')
equal(started.data.remoteNumber, '5550000002')
equal(started.data.status, 'ringing')
equal(started.data.voiceChannel, nil)
equal(h.events[1].source, 1)
equal(h.events[2].source, 2)
equal(h.events[2].args[1].direction, 'incoming')
local rejected = h.request('accept', 1, { id = started.data.id }).result()
conflict(rejected, 'only callee can accept')
local accepted = h.request('accept', 2, { id = started.data.id }).result()
equal(accepted.ok, true)
equal(accepted.data.status, 'active')
equal(h.voice[1][2], 1)
equal(h.voice[2][2], 2)
equal(h.voice[1][3], h.voice[2][3])
local ended = h.request('hangup', 1, { id = started.data.id }).result()
equal(ended.ok, true)
equal(ended.data.status, 'ended')
equal(h.calling.callByDevice[1], nil)
equal(h.calling.callByDevice[2], nil)
equal(count(h.calling.activeById), 0)
equal(h.voice[3][1], 'leave')
equal(h.voice[4][1], 'leave')
equal(h.request('start', 1, { to = '5550000001' }).result().error.code, 'INVALID_INPUT')
equal(h.request('start', 1, { to = '5550000099' }).result().error.code, 'NOT_FOUND')
do -- a declined video invitation tells the requester, and only closes it for the one who declined
    local v = host()
    exports['kora_phone-stevie'] = { randomHex = function() return 'video-epoch' end }
    local call = v.request('start', 1, { to = '5550000002' }).result().data
    equal(v.request('accept', 2, { id = call.id }).result().ok, true)
    local before = #v.events
    equal(v.request('videoControl', 1, { id = call.id, action = 'request' }).result().ok, true)
    local decline = v.request('videoControl', 2, { id = call.id, action = 'decline', epoch = 'video-epoch' }).result()
    equal(decline.ok, true)
    local sent = {}
    for i = before + 1, #v.events do
        local e = v.events[i]
        if e.name == 'kora_phone:client:calls:videoControl' then sent[e.source] = (sent[e.source] or '') .. e.args[1].action .. ' ' end
    end
    equal(sent[1], 'pending decline ', 'requester hears the decline')
    equal(sent[2], 'request stop ', 'decliner just closes the invitation')
end
print(('PASS call-start coroutine regression: %d checks'):format(checks))
local retirementChecks = checks
for _, phase in ipairs({ 'caller', 'lookup', 'block', 'create' }) do
    for _, replaced in ipairs({ false, true }) do
        local h = host(); h.pause = phase
        local request = h.request('start', 1, { to = '5550000002' })
        equal(coroutine.status(request.thread), 'suspended')
        h.retire(1)
        if replaced then h.reopen(1, 4) end
        h.complete(request)
        retired(request.result(), 'retired caller cannot continue after ' .. phase)
        equal(request.arity(), 1)
        equal(count(h.calling.activeById), 0)
        equal(h.calling.callByDevice[1], nil)
        equal(h.calling.callByDevice[2], nil)
        equal(#h.events, 0, 'retired start emits no ringing event')
        equal(#h.timers, 0)
        equal(count(h.rows), phase == 'create' and 1 or 0)
        for _, row in pairs(h.rows) do equal(row.status, 'cancelled', 'issued insert is retired conditionally') end
    end
end
for _, participant in ipairs({ 1, 2 }) do
    local h = host(); h.pause = 'create'
    local request = h.request('start', 1, { to = '5550000002' })
    local old = KoraPhone.Sessions.bySource[participant]
    h.reopen(participant, participant) -- Same character, different local session record.
    equal(KoraPhone.Sessions.bySource[participant] == old, false)
    h.complete(request)
    conflict(request.result(), 'a replacement participant session retires the old start')
    equal(count(h.calling.activeById), 0)
    equal(count(h.calling.callByDevice), 0)
    equal(#h.events, 0)
    for _, row in pairs(h.rows) do equal(row.status, 'cancelled') end
end
for _, participant in ipairs({ 1, 2 }) do
    local h = host(); h.pause = 'create'
    local request = h.request('start', 1, { to = '5550000002' })
    h.retire(participant, true)
    h.complete(request)
    sessionRefused(request.result(), 'raw drop retires a pending participant')
    equal(count(h.calling.activeById), 0)
    equal(count(h.calling.callByDevice), 0)
    equal(#h.events, 0)
end
local sessionless = host()
KoraPhone.Sessions.close(1)
equal(sessionless.request('start', 1, { to = '5550000002' }).result().ok, true, 'existing start API accepts a loaded caller without a phone session')
local sessionlessRetired = host()
KoraPhone.Sessions.close(1); sessionlessRetired.pause = 'create'
local oldStart = sessionlessRetired.request('start', 1, { to = '5550000002' })
sessionlessRetired.retire(1); sessionlessRetired.complete(oldStart)
sessionRefused(oldStart.result(), 'current-character check still protects an initially sessionless caller')
equal(#sessionlessRetired.events, 0)
for _, failure in ipairs({ 'false', 'error' }) do
    local h = host(); h.pause = 'create'
    local request = h.request('start', 1, { to = '5550000002' })
    h.reopen(1, 1); h.pause = 'transition'
    h.complete(request, nil, nil, true)
    equal(coroutine.status(request.thread), 'suspended', 'retirement update can also await SQL')
    equal(count(h.calling.callByDevice), 0, 'release local reservations before attempted SQL cleanup')
    equal(count(h.calling.activeById), 0)
    equal(#h.events, 0)
    local replacement = h.request('start', 1, { to = '5550000003' })
    equal(replacement.result().ok, true, 'a current request can start during old SQL cleanup')
    if failure == 'error' then h.complete(request, nil, 'controlled retirement failure') else h.complete(request, 0) end
    equal(request.result().ok, false)
    equal(request.result().error.code, failure == 'error' and 'INTERNAL_ERROR' or 'CONFLICT')
    equal(request.arity(), 1)
    equal(h.calling.callByDevice[1], replacement.result().data.id, 'old cleanup cannot clear a newer call')
    equal(count(h.calling.activeById), 1)
    equal(#h.events, 2, 'only the replacement call publishes')
    local statuses = {}
    for _, row in pairs(h.rows) do statuses[row.status] = (statuses[row.status] or 0) + 1 end
    equal(statuses.ringing, 2, 'failed cleanup cannot undo the already-issued SQL insert')
end
print(('PASS call-start retirement regression: %d checks'):format(checks - retirementChecks))
`;
process.stdout.write(execFileSync(process.env.LUA || "lua", ["-", root], { input: callingRegression, encoding: "utf8" }));

// Run the real video code (web/src/core/useCallVideo.ts and web/src/gameVideo.ts) with inert camera/RTC boundaries.
// The game camera is a canvas fed by the client (never getUserMedia), and video only starts after the server-issued
// epoch is accepted through the host events.
function loadTs(file, requires, globals = {}) {
  const ts = require(path.join(root, "web/node_modules/typescript"));
  const vm = require("node:vm");
  const out = ts.transpileModule(read(file), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(out, { module, exports: module.exports, require: name => { if (!(name in requires)) throw new Error(`unexpected import ${name}`); return requires[name]; }, ...globals }, { filename: file });
  return module.exports;
}

async function videoConsentRegression() {
  let checks = 0;
  const equal = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };

  // 1. The hook: signals, epochs, consent and cleanup, with GameVideo replaced by a recording stub.
  const instances = [];
  class FakeVideo {
    constructor() { this.received = []; this.stopped = 0; this.paused = undefined; instances.push(this); }
    async start(_ice, polite, onSignal, onStream) { if (FakeVideo.gate) await FakeVideo.gate; this.polite = polite; this.onSignal = onSignal; this.onStream = onStream; }
    async receive(signal) { this.received.push(signal); }
    setPaused(value) { this.paused = value; }
    stop() { this.stopped++; }
  }
  const sent = [], nuiCalls = [], dispatched = [];
  const hookModule = loadTs("web/src/core/useCallVideo.ts", {
    react: { useCallback: fn => fn, useRef: value => ({ current: value }) },
    "../api": { api: async () => ({}), isPreview: false, nui: async (route, body) => { nuiCalls.push([route, body]); return { ok: true }; }, sendSignal: value => { sent.push(value); } },
    "../gameVideo": { GameVideo: FakeVideo },
  });
  const callRef = { current: { id: "call-1", status: "active", direction: "incoming" } };
  const device = { video: { iceServers: [] } };
  const video = hookModule.useCallVideo({ dispatch: action => dispatched.push(action), callRef, device, paused: false });
  const offer = { id: "call-1", epoch: "e1", kind: "offer", sdp: { type: "offer", sdp: "remote-offer" } };

  await video.handleVideoSignal(offer);
  equal(instances.length, 0, "a remote offer alone cannot start the local camera");
  video.videoEpoch.current = "e1";
  await video.handleVideoSignal({ ...offer, id: "other-call" });
  await video.handleVideoSignal({ ...offer, epoch: "stale" });
  await video.handleVideoSignal(null);
  equal(instances.length, 0, "signals for another call, a stale epoch or garbage are ignored");

  let release; FakeVideo.gate = new Promise(resolve => { release = resolve; });
  const starting = video.beginVideo();
  await video.handleVideoSignal(offer);
  release(); await starting; FakeVideo.gate = undefined;
  equal(instances[0].received.length, 1, "a signal arriving while the session starts is queued, then delivered once");
  equal(instances.length, 1, "an accepted epoch starts exactly one game video session");
  equal(instances[0].polite, true, "the incoming side is the polite peer");
  await video.beginVideo();
  equal(instances.length, 1, "starting twice does not open a second camera");
  await video.handleVideoSignal(offer);
  equal(instances[0].received.length, 2, "once the session is ready a matching signal reaches the peer");
  instances[0].onSignal({ kind: "answer", sdp: { type: "answer", sdp: "x" } });
  equal(sent[0].id, "call-1"); equal(sent[0].epoch, "e1"); equal(sent[0].kind, "answer");

  video.stopVideo();
  equal(instances[0].stopped, 1, "stopping releases the game video session");
  video.stopVideo(); equal(instances[0].stopped, 1, "cleanup releases the camera once");
  equal(video.videoEpoch.current, undefined, "the epoch is cleared when video stops");
  equal(dispatched.at(-1).patch.on, false);
  await video.handleVideoSignal(offer); equal(instances.length, 1, "no signal restarts video after stop");
  callRef.current = { id: "call-1", status: "ringing", direction: "incoming" };
  video.videoEpoch.current = "e2"; await video.beginVideo();
  equal(instances.length, 1, "video never begins before the call is active");

  // 2. The real GameVideo: inert RTC/canvas/camera boundaries, perfect negotiation and teardown.
  const state = { cameraCalls: [], signals: [], peers: [], streams: [], frames: 0 };
  class Peer {
    constructor(config) { this.config = config; this.senders = []; this.ice = []; this.signalingState = "stable"; state.peers.push(this); }
    addTrack(track, owner) { this.senders.push({ track, owner }); }
    async setRemoteDescription(value) { this.remote = value; this.remoteDescription = value; }
    async setLocalDescription(value) { this.local = value; this.localDescription = { toJSON: () => value }; }
    async createAnswer() { return { type: "answer", sdp: "inert-answer" }; }
    async createOffer() { return { type: "offer", sdp: "inert-offer" }; }
    async addIceCandidate(value) { this.ice.push(value); }
    close() { this.closed = true; }
    restartIce() {}
  }
  class Stream { constructor() { this.tracks = []; } getTracks() { return this.tracks; } getVideoTracks() { return this.tracks; } addTrack(t) { this.tracks.push(t); } }
  const track = { id: "t1", enabled: true, stop: () => { state.stopped = (state.stopped || 0) + 1; } };
  const gl = new Proxy({}, { get: (_t, key) => key === "getShaderParameter" || key === "getProgramParameter" ? () => true : key === "getAttribLocation" ? () => 0 : key === "getExtension" ? () => null : () => ({}) });
  const canvas = { addEventListener() {}, removeEventListener() {}, getContext: () => gl, captureStream: () => { const s = new Stream(); s.tracks.push(track); state.streams.push(s); return s; } };
  const globals = {
    window: { GetParentResourceName: () => "kora_phone", innerWidth: 360, innerHeight: 640 },
    fetch: async (url, init) => { state.cameraCalls.push([url, JSON.parse(init.body)]); return { ok: true, json: async () => ({ ok: true }) }; },
    crypto: { randomUUID: () => "camera-token" },
    document: { createElement: () => canvas },
    requestAnimationFrame: () => 1, cancelAnimationFrame: () => {},
    RTCPeerConnection: Peer, MediaStream: Stream, setTimeout: () => 1, clearTimeout: () => {}, console,
    Float32Array, Uint8Array, Promise, Error,
  };
  const { GameVideo } = loadTs("web/src/gameVideo.ts", {}, globals);
  const game = new GameVideo();
  const local = [];
  await game.start([], false, signal => state.signals.push(signal), (stream, isLocal) => local.push([stream, isLocal]), message => { state.error = message; });
  equal(state.cameraCalls[0][0], "https://kora_phone/camera:videoStart", "the client camera is started through the NUI route, not getUserMedia");
  equal(state.cameraCalls[0][1].token, "camera-token");
  const peer = state.peers[0];
  equal(peer.senders.length, 1, "exactly one local video track is published"); equal(peer.senders[0].track, track);
  equal(local[0][1], true, "the local stream is reported as local");
  await expect_start_twice(game);
  await game.receive({ kind: "offer", sdp: { type: "offer", sdp: "remote-offer" } });
  equal(peer.remote.sdp, "remote-offer"); equal(peer.local.type, "answer");
  equal(state.signals[0].kind, "answer");
  await game.receive({ kind: "ice", candidate: { candidate: "inert-ice" } });
  equal(peer.ice[0].candidate, "inert-ice");
  await game.receive({ kind: "answer", sdp: { type: "offer", sdp: "mismatched" } });
  equal(peer.remote.sdp, "remote-offer", "a description whose type disagrees with its kind is ignored");
  peer.onicecandidate({ candidate: { toJSON: () => ({ candidate: "local-ice" }) } });
  equal(state.signals.at(-1).kind, "ice");
  game.setPaused(true); equal(track.enabled, false, "pausing disables the local track");
  game.stop();
  equal(peer.closed, true); equal(state.stopped, 1, "teardown releases the local tracks");
  equal(state.cameraCalls.at(-1)[0], "https://kora_phone/camera:videoStop", "teardown stops the client camera");
  game.stop(); equal(state.stopped, 1, "a second stop releases nothing again");
  await game.receive({ kind: "ice", candidate: { candidate: "late" } }); equal(peer.ice.length, 1, "signals after stop are dropped");
  console.log(`PASS video consent: ${checks} checks on the real call-video hook and GameVideo with inert camera/RTC boundaries`);

  async function expect_start_twice(instance) {
    await assert.rejects(() => instance.start([], false, () => {}, () => {}, () => {}), /already active/);
    checks++;
  }
}
videoConsentRegression().catch(error => { console.error(error); process.exitCode = 1; });
