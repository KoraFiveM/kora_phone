KoraPhone.Services = KoraPhone.Services or {}
local Mail = {}
KoraPhone.Services.Mail = Mail

local invalid = PhoneInvalid

function Mail.list(source, payload)
    local device, err = KoraPhone.Permissions.requireDevice(source)
    if not device then
        return err
    end
    payload = type(payload) == 'table' and payload or {}
    local box, boxError = PhoneValidation.enum(payload.box or 'inbox', 'box', { 'inbox', 'sent' })
    if not box then
        return invalid(boxError)
    end
    local page, pageError = PhoneValidation.page(payload)
    if not page then
        return invalid(pageError)
    end
    local rows = KoraPhone.Repositories.Mail.list(device.id, box, page.limit, page.cursor)
    return PhoneResult({ items = rows, nextCursor = #rows == page.limit and rows[#rows].id or nil })
end

function Mail.send(source, payload)
    local sender, err = KoraPhone.Permissions.requireDevice(source)
    if not sender then
        return err
    end
    local mail, validationError = PhoneContracts.mail(payload)
    if not mail then
        return invalid(validationError)
    end
    if mail.to == sender.phoneNumber then
        return invalid('Cannot mail your own number')
    end
    local recipient = KoraPhone.Repositories.Phones.findByNumber(mail.to)
    if not recipient then
        return PhoneError(PhoneConstants.Errors.NOT_FOUND, 'Recipient was not found')
    end
    if KoraPhone.Repositories.Blocks.isEitherBlocked(sender.id, recipient.id) then
        return PhoneError(PhoneConstants.Errors.FORBIDDEN, 'Mail is unavailable for this contact')
    end
    local id =
        KoraPhone.Repositories.Mail.insert(sender.id, recipient.id, mail.subject, mail.body, mail.clientRequestId)
    if not id then
        return PhoneResult({ sent = true, replayed = true })
    end
    local target = KoraPhone.Sessions.sourceByNumber(recipient.phoneNumber)
    if target then
        TriggerClientEvent('kora_phone:client:mail:new', target, {
            id = id,
            sender = sender.phoneNumber,
            subject = mail.subject,
        })
    end
    return PhoneResult({ sent = true, id = id })
end

function Mail.markRead(source, payload)
    local device, err = KoraPhone.Permissions.requireDevice(source)
    if not device then
        return err
    end
    local id, validationError = PhoneValidation.integer(type(payload) == 'table' and payload.id, 'id', 1)
    if not id then
        return invalid(validationError)
    end
    KoraPhone.Repositories.Mail.markRead(device.id, id)
    return PhoneResult({ id = id })
end

function Mail.delete(source, payload)
    local device, err = KoraPhone.Permissions.requireDevice(source)
    if not device then
        return err
    end
    local id, validationError = PhoneValidation.integer(type(payload) == 'table' and payload.id, 'id', 1)
    if not id then
        return invalid(validationError)
    end
    if not KoraPhone.Repositories.Mail.delete(device.id, id) then
        return PhoneError(PhoneConstants.Errors.NOT_FOUND, 'Mail was not found')
    end
    return PhoneResult({ id = id })
end
