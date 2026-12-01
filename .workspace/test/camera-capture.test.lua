-- Run from the resource root: lua .workspace/test/camera-capture.test.lua
local timer, upload, request, replies, closes, throws
function CreateThread() end
function GetResourceState() return 'started' end
Kora = {
    lang = function(key) return key end,
    keybind = { add = function() end },
    timers = {
        setTimeout = function(callback, ms) assert(ms == 30000); timer = callback; return 1 end,
        setInterval = function() return 1 end,
        clearInterval = function() end,
    },
    screenshot = { requestScreenshotUpload = function(_, _, _, callback)
        if throws then error('provider unavailable') end
        upload = callback
    end },
}
json = { decode = function() return { receipt = 'receipt' } end }
KoraPhone = { State = { cameraMode = true }, ServerCallback = function(name, _, callback)
    request = { name = name, callback = callback }
end }
function AddEventHandler() end
function GetCurrentResourceName() return "kora_phone" end
dofile('client/camera.lua')
KoraPhone.Camera.Close = function() closes = closes + 1; KoraPhone.State.cameraMode = false end
local function start()
    timer, upload, request, replies, closes, throws = nil, nil, nil, {}, 0, false
    KoraPhone.State.cameraMode = true
    KoraPhone.Camera.Capture(function(result) replies[#replies + 1] = result end)
end
local function beginUpload()
    request.callback({ ok = true, data = { upload = {
        mode = 'multipart-upload', token = 'token', uploadUrl = 'https://upload.example/photo'
    } } })
end
start()
timer()
assert(#replies == 1 and replies[1].error.code == 'CAPTURE_TIMEOUT' and closes == 1)
beginUpload()
assert(upload == nil, 'late tickets must not start uploads')
start()
beginUpload()
timer()
upload('{}')
assert(#replies == 1 and closes == 1)
assert(request.name == 'kora_phone:server:requestMediaUpload', 'late uploads must not be completed')
start()
throws = true
beginUpload()
assert(#replies == 1 and replies[1].error == 'UPLOAD_FAILED' and closes == 1)
timer()
assert(#replies == 1 and closes == 1)
start()
beginUpload()
upload('{}')
assert(request.name == 'kora_phone:server:completeMediaUpload')
request.callback({ ok = true, data = { id = 7 } })
timer()
assert(#replies == 1 and replies[1].ok and closes == 0)
print('PASS camera capture: stalled callbacks recover, late callbacks ignored, export errors recover, success preserved')