KoraPhone.Services = KoraPhone.Services or {}
local Calling = {
    activeById = {},
    callByDevice = {},
    nextVoiceChannel = 31000,
}
KoraPhone.Services.Calling = Calling

local terminal = { ended = true, rejected = true, missed = true, cancelled = true }
local config = Config.Calls or {}
local ringTimeoutMs = math.max(10000, math.min(120000, tonumber(config.RingTimeoutMs) or 30000))
local channelMinimum = math.max(1, tonumber(config.VoiceChannelMinimum) or 31000)
local channelMaximum = math.max(channelMinimum + 10, tonumber(config.VoiceChannelMaximum) or 60999)
Calling.nextVoiceChannel = channelMinimum

local function publicCall(call, viewerDeviceId)
    local outgoing = viewerDeviceId == call.callerDeviceId
    return {
        id = call.id,
        direction = outgoing and 'outgoing' or 'incoming',
        remoteNumber = outgoing and call.calleeNumber or call.callerNumber,
        status = call.status,
        startedAt = call.startedAt,
        answeredAt = call.answeredAt,
        voiceChannel = call.status == 'active' and call.voiceChannel or nil,
    }
end

local function sourceForDevice(deviceId)
    for source, session in pairs(KoraPhone.Sessions.bySource) do
        if session.deviceId == deviceId then
            return source
        end
    end
end

local function notify(call, eventName, payload)
    local callerSource = sourceForDevice(call.callerDeviceId)
    local calleeSource = sourceForDevice(call.calleeDeviceId)
    if callerSource then
        TriggerClientEvent(eventName, callerSource, payload or publicCall(call, call.callerDeviceId))
    end
    if calleeSource then
        TriggerClientEvent(eventName, calleeSource, payload or publicCall(call, call.calleeDeviceId))
    end
end

local function allocateChannel()
    local attempts = channelMaximum - channelMinimum + 1
    for _ = 1, attempts do
        local candidate = Calling.nextVoiceChannel
        Calling.nextVoiceChannel = candidate >= channelMaximum and channelMinimum or candidate + 1
        local used = false
        for _, call in pairs(Calling.activeById) do
            if call.voiceChannel == candidate and not terminal[call.status] then
                used = true
                break
            end
        end
        if not used then
            return candidate
        end
    end
end

local function makeId()
    local template = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'
    return template:gsub('[xy]', function(character)
        local value = character == 'x' and math.random(0, 15) or math.random(8, 11)
        return string.format('%x', value)
    end)
end

local function clear(call)
    if Calling.callByDevice[call.callerDeviceId] == call.id then
        Calling.callByDevice[call.callerDeviceId] = nil
    end
    if Calling.callByDevice[call.calleeDeviceId] == call.id then
        Calling.callByDevice[call.calleeDeviceId] = nil
    end
    Calling.activeById[call.id] = nil
end

local function finish(call, finalStatus, reason)
    if not call or terminal[call.status] then
        return false
    end
    local prior = call.status
    if not KoraPhone.Repositories.Calls.transition(call.id, { prior }, finalStatus, reason) then
        return false
    end
    if prior == 'active' then
        KoraPhone.Integrations.Voice.leave(sourceForDevice(call.callerDeviceId), call.voiceChannel)
        KoraPhone.Integrations.Voice.leave(sourceForDevice(call.calleeDeviceId), call.voiceChannel)
    end
    call.status = finalStatus
    call.endedReason = reason
    notify(call, 'kora_phone:client:calls:ended', {
        id = call.id,
        status = finalStatus,
        reason = reason,
    })
    clear(call)
    return true
end

local function participant(call, deviceId)
    return call and (call.callerDeviceId == deviceId or call.calleeDeviceId == deviceId)
end

local function activeOwnedCall(source, payload)
    local device, err = KoraPhone.Permissions.requireDevice(source, true)
    if not device then
        return nil, nil, err
    end
    if type(payload) ~= 'table' or type(payload.id) ~= 'string' or #payload.id < 32 or #payload.id > 40 then
        return nil, nil, PhoneError(PhoneConstants.Errors.INVALID_INPUT, 'Call id is invalid')
    end
    local call = Calling.activeById[payload.id]
    if not participant(call, device.id) then
        return nil, nil, PhoneError(PhoneConstants.Errors.NOT_FOUND, 'Call was not found')
    end
    return call, device
end

local function isCurrentCharacter(source, citizenId, session)
    return KoraPhone.GetCitizenId(source) == citizenId
        and (not session or KoraPhone.Sessions.bySource[source] == session)
end

function Calling.start(source, payload)
    -- Capture identity BEFORE the first yielding lookup: if the session is replaced while
    -- requireDevice waits on SQL, the later isCurrentCharacter checks must see the change.
    local callerSession = KoraPhone.Sessions.bySource[source]
    local callerCitizenId = KoraPhone.GetCitizenId(source)
    local device, deviceError = KoraPhone.Permissions.requireDevice(source)
    if not device then
        return deviceError
    end
    if not device.cellular then
        return PhoneError(PhoneConstants.Errors.FORBIDDEN, 'An active SIM is required for calls')
    end
    local caller = device
    local number, validationError = PhoneValidation.phoneNumber(type(payload) == 'table' and payload.to)
    if not number then
        return PhoneError(PhoneConstants.Errors.INVALID_INPUT, validationError)
    end
    if number == caller.phoneNumber then
        return PhoneError(PhoneConstants.Errors.INVALID_INPUT, 'Cannot call your own number')
    end
    if Calling.callByDevice[caller.id] then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Already in a call')
    end

    if not isCurrentCharacter(source, callerCitizenId, callerSession) then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call participant is unavailable')
    end

    local callee = KoraPhone.Repositories.Phones.findByNumber(number)
    if not callee then
        return PhoneError(PhoneConstants.Errors.NOT_FOUND, 'Number was not found')
    end
    if not isCurrentCharacter(source, callerCitizenId, callerSession) then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call participant is unavailable')
    end
    if KoraPhone.Repositories.Blocks.isEitherBlocked(caller.id, callee.id) then
        return PhoneError(PhoneConstants.Errors.NOT_FOUND, 'Number was not found')
    end
    if not isCurrentCharacter(source, callerCitizenId, callerSession) then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call participant is unavailable')
    end
    if Calling.callByDevice[caller.id] then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Already in a call')
    end
    if Calling.callByDevice[callee.id] then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Number is busy')
    end
    local calleeSource = KoraPhone.Sessions.sourceByNumber(number)
    if not calleeSource then
        return PhoneError(PhoneConstants.Errors.NOT_FOUND, 'Number is unavailable')
    end
    local calleeSession = KoraPhone.Sessions.bySource[calleeSource]
    local voiceChannel = allocateChannel()
    if not voiceChannel then
        return PhoneError(PhoneConstants.Errors.INTERNAL, 'No call channel is available')
    end

    local call = {
        id = makeId(),
        callerDeviceId = caller.id,
        calleeDeviceId = callee.id,
        callerNumber = caller.phoneNumber,
        calleeNumber = callee.phoneNumber,
        status = 'ringing',
        voiceChannel = voiceChannel,
        startedAt = os.time(),
    }
    -- Keep both devices busy while the database insert yields.
    Calling.callByDevice[caller.id] = call.id
    Calling.callByDevice[callee.id] = call.id
    local ok, created = pcall(KoraPhone.Repositories.Calls.create, call)
    if not ok or not created then
        clear(call)
        if not ok then
            error(created, 0)
        end
        return PhoneError(PhoneConstants.Errors.INTERNAL, 'Unable to create call')
    end
    if
        not isCurrentCharacter(source, callerCitizenId, callerSession)
        or not isCurrentCharacter(calleeSource, calleeSession.citizenId, calleeSession)
    then
        clear(call)
        KoraPhone.Repositories.Calls.transition(call.id, { 'ringing' }, 'cancelled', 'participant_unavailable')
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call participant is unavailable')
    end
    Calling.activeById[call.id] = call
    TriggerClientEvent('kora_phone:client:calls:outgoing', source, publicCall(call, caller.id))
    TriggerClientEvent('kora_phone:client:calls:incoming', calleeSource, publicCall(call, callee.id))

    SetTimeout(ringTimeoutMs, function()
        local current = Calling.activeById[call.id]
        if current and current.status == 'ringing' then
            finish(current, 'missed', 'ring_timeout')
        end
    end)
    return PhoneResult(publicCall(call, caller.id))
end

function Calling.accept(source, payload)
    local call, device, err = activeOwnedCall(source, payload)
    if not call then
        return err
    end
    if device.id ~= call.calleeDeviceId or call.status ~= 'ringing' then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call cannot be accepted')
    end
    if not KoraPhone.Repositories.Calls.transition(call.id, { 'ringing' }, 'active') then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call state changed')
    end
    call.status = 'active'
    local callerSource = sourceForDevice(call.callerDeviceId)
    local calleeSource = sourceForDevice(call.calleeDeviceId)
    if not callerSource or not calleeSource then
        finish(call, 'cancelled', 'participant_unavailable')
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call participant is unavailable')
    end
    if not KoraPhone.Integrations.Voice.join(callerSource, calleeSource, call.voiceChannel) then
        finish(call, 'ended', 'voice_unavailable')
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Voice service is unavailable')
    end
    call.answeredAt = os.time()
    notify(call, 'kora_phone:client:calls:accepted')
    return PhoneResult(publicCall(call, device.id))
end

function Calling.reject(source, payload)
    local call, device, err = activeOwnedCall(source, payload)
    if not call then
        return err
    end
    if device.id ~= call.calleeDeviceId or call.status ~= 'ringing' then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call cannot be rejected')
    end
    if not finish(call, 'rejected', 'declined') then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call changed; try again')
    end
    return PhoneResult({ id = call.id, status = 'rejected' })
end

function Calling.hangup(source, payload)
    local call, _, err = activeOwnedCall(source, payload)
    if not call then
        return err
    end
    local finalStatus = call.status == 'ringing' and 'cancelled' or 'ended'
    if not finish(call, finalStatus, 'hangup') then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call changed; try again')
    end
    return PhoneResult({ id = call.id, status = finalStatus })
end

function Calling.history(source, payload)
    local device, err = KoraPhone.Permissions.requireDevice(source)
    if not device then
        return err
    end
    payload = type(payload) == 'table' and payload or {}
    local limit, validationError = PhoneValidation.integer(
        payload.limit or Config.Limits.PageSizeDefault,
        'limit',
        1,
        Config.Limits.PageSizeMaximum
    )
    if not limit then
        return PhoneError(PhoneConstants.Errors.INVALID_INPUT, validationError)
    end
    local cursor = payload.cursor
    if cursor ~= nil and (type(cursor) ~= 'string' or not cursor:match('^[0-9a-fA-F%-]+$') or #cursor ~= 36) then
        return PhoneError(PhoneConstants.Errors.INVALID_INPUT, 'cursor is invalid')
    end
    local rows = KoraPhone.Repositories.Calls.listForDevice(device.id, limit, cursor)
    return PhoneResult({ items = rows, nextCursor = #rows == limit and rows[#rows].id or nil })
end

-- Relays a WebRTC offer/answer/ICE candidate to the other side of an active call.
-- Opaque to the server: the browsers on both ends are the ones that parse and
-- validate it as SDP/ICE, this just checks shape and bounds the size.
function Calling.videoSignal(source, payload)
    local call, device, err = activeOwnedCall(source, payload)
    if not call then
        return err
    end
    if call.status ~= 'active' then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call is not active')
    end
    if not call.video or not call.video.accepted or payload.epoch ~= call.video.epoch then
        return PhoneError(PhoneConstants.Errors.FORBIDDEN, 'Video has not been accepted')
    end
    local signal, validationError = PhoneContracts.callSignal(payload)
    if not signal then
        return PhoneError(PhoneConstants.Errors.INVALID_INPUT, validationError)
    end
    local targetDeviceId = device.id == call.callerDeviceId and call.calleeDeviceId or call.callerDeviceId
    local targetSource = sourceForDevice(targetDeviceId)
    if not targetSource then
        return PhoneError(PhoneConstants.Errors.NOT_FOUND, 'The other participant is unavailable')
    end
    TriggerClientEvent('kora_phone:client:calls:signal', targetSource, {
        id = call.id,
        epoch = call.video.epoch,
        kind = signal.kind,
        sdp = signal.sdp,
        candidate = signal.candidate,
    })
    return PhoneResult(true)
end

function Calling.videoControl(source, payload)
    local call, device, err = activeOwnedCall(source, payload)
    if not call then
        return err
    end
    if call.status ~= 'active' or not device.cellular then
        return PhoneError(PhoneConstants.Errors.CONFLICT, 'Call is not active')
    end
    local otherId = device.id == call.callerDeviceId and call.calleeDeviceId or call.callerDeviceId
    local target = sourceForDevice(otherId)
    if not target then
        return PhoneError(PhoneConstants.Errors.NOT_FOUND, 'Other participant is unavailable')
    end
    local action = payload.action
    if action == 'request' then
        if not Config.Calls.Video.Enabled then
            return PhoneError(PhoneConstants.Errors.FORBIDDEN, 'Video is disabled')
        end
        if call.video and not call.video.accepted and call.video.expires < os.time() then
            call.video = nil
        end
        if call.video then
            return PhoneError(PhoneConstants.Errors.CONFLICT, 'A video request is already active')
        end
        call.video = {
            requester = device.id,
            expires = os.time() + 30,
            epoch = exports[GetCurrentResourceName()]:randomHex(16),
        }
        TriggerClientEvent('kora_phone:client:calls:videoControl', target, {
            id = call.id,
            action = 'request',
            epoch = call.video.epoch,
        })
        TriggerClientEvent('kora_phone:client:calls:videoControl', source, {
            id = call.id,
            action = 'pending',
            epoch = call.video.epoch,
        })
        local epoch = call.video.epoch
        SetTimeout(30000, function()
            if call.video and call.video.epoch == epoch and not call.video.accepted then
                call.video = nil
                notify(call, 'kora_phone:client:calls:videoControl', { id = call.id, action = 'stop' })
            end
        end)
    elseif action == 'accept' then
        local v = call.video
        if not v or payload.epoch ~= v.epoch or v.accepted or v.requester == device.id or v.expires < os.time() then
            return PhoneError(PhoneConstants.Errors.FORBIDDEN, 'Video request expired')
        end
        v.accepted = true
        notify(call, 'kora_phone:client:calls:videoControl', { id = call.id, action = 'accept', epoch = v.epoch })
    elseif action == 'decline' or action == 'stop' then
        if call.video and payload.epoch ~= call.video.epoch then
            return PhoneError(PhoneConstants.Errors.FORBIDDEN, 'Video session changed')
        end
        local declined = action == 'decline'
            and call.video
            and not call.video.accepted
            and call.video.requester ~= device.id
        call.video = nil
        if declined then
            -- The requester learns why the invitation went away; the one who declined just closes it.
            TriggerClientEvent('kora_phone:client:calls:videoControl', target, { id = call.id, action = 'decline' })
            TriggerClientEvent('kora_phone:client:calls:videoControl', source, { id = call.id, action = 'stop' })
        else
            notify(call, 'kora_phone:client:calls:videoControl', { id = call.id, action = 'stop' })
        end
    else
        return PhoneError(PhoneConstants.Errors.INVALID_INPUT, 'Invalid call control')
    end
    return PhoneResult(true)
end

function Calling.voiceFailure(source, callId)
    local session = KoraPhone.Sessions.bySource[source]
    local call = type(callId) == 'string' and Calling.activeById[callId] or nil
    if not session or not participant(call, session.deviceId) or call.status ~= 'active' then
        return
    end
    finish(call, 'ended', 'voice_unavailable')
end

function Calling.disconnect(source, reason)
    local session = KoraPhone.Sessions.bySource[source]
    if not session then
        return
    end
    local callId = Calling.callByDevice[session.deviceId]
    local call = callId and Calling.activeById[callId]
    if call then
        finish(call, call.status == 'ringing' and 'cancelled' or 'ended', reason or 'disconnected')
    end
end

function Calling.disconnectDevice(deviceId, reason, expectedCallId)
    local id = Calling.callByDevice[deviceId]
    if expectedCallId and id ~= expectedCallId then
        return
    end
    local call = id and Calling.activeById[id]
    if call then
        finish(call, call.status == 'ringing' and 'cancelled' or 'ended', reason or 'handset_changed')
    end
end

function Calling.shutdown(reason)
    local ids = {}
    for id in pairs(Calling.activeById) do
        ids[#ids + 1] = id
    end
    for _, id in ipairs(ids) do
        local call = Calling.activeById[id]
        if call then
            finish(call, call.status == 'ringing' and 'cancelled' or 'ended', reason or 'resource_restart')
        end
    end
    if Calling.ready then
        KoraPhone.Repositories.Calls.endUnfinished(reason or 'resource_restart')
    end
end

AddEventHandler('playerDropped', function()
    Calling.disconnect(source, 'disconnected')
end)

-- kora_voice does not clear call membership on logout, so the call ends here.
AddEventHandler('kora_core:server:playerUnloaded', function(source, _, cause)
    Calling.disconnect(source, cause == 'logout' and 'character_unload' or 'disconnected')
end)

-- Schema setup owns recovery; a fixed delay can run before the calls table exists.
function Calling.initialize()
    local recovered = KoraPhone.Repositories.Calls.endUnfinished('resource_restart')
    if recovered == nil or recovered == false then
        error('Call recovery did not finish')
    end
    Calling.ready = true
end

AddEventHandler('onResourceStop', function(resource)
    if resource == GetCurrentResourceName() then
        Calling.shutdown('resource_restart')
    end
end)
