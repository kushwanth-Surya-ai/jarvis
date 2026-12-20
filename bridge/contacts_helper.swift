import Contacts
import Foundation

struct LabeledValue: Codable {
  let label: String
  let value: String
}

struct AddressValue: Codable {
  let label: String
  let formatted: String
  let street: String
  let city: String
  let state: String
  let postalCode: String
  let country: String
}

struct ContactRecord: Codable {
  let id: String
  let fullName: String
  let givenName: String
  let familyName: String
  let nickname: String
  let organization: String
  let jobTitle: String
  let phones: [LabeledValue]
  let emails: [LabeledValue]
  let addresses: [AddressValue]
  let relations: [LabeledValue]
  let birthday: String?
  let birthdayDaysUntil: Int?
  let note: String?
  let thumbnailBase64: String?
  let isMe: Bool
}

struct OutputPayload: Codable {
  let ok: Bool
  let status: String
  let message: String?
  let contacts: [ContactRecord]
}

func writeJSON(_ payload: OutputPayload) {
  let enc = JSONEncoder()
  if let data = try? enc.encode(payload), let str = String(data: data, encoding: .utf8) {
    print(str)
  } else {
    print("{\"ok\":false,\"status\":\"error\",\"message\":\"JSON encode failed\",\"contacts\":[]}")
  }
}

func cleanLabel(_ raw: String?) -> String {
  guard let raw = raw, !raw.isEmpty else { return "other" }
  return CNLabeledValue<NSString>.localizedString(forLabel: raw)
}

func computeDaysUntilBirthday(_ dc: DateComponents?) -> (String?, Int?) {
  guard let dc = dc, let month = dc.month, let day = dc.day else { return (nil, nil) }
  let cal = Calendar.current
  let now = Date()
  let startToday = cal.startOfDay(for: now)
  let year = cal.component(.year, from: startToday)

  var targetComps = DateComponents(year: year, month: month, day: day)
  var nextDate = cal.date(from: targetComps)
  if let d = nextDate, d < startToday {
    targetComps.year = year + 1
    nextDate = cal.date(from: targetComps)
  }

  let fmt = DateFormatter()
  fmt.dateFormat = dc.year != nil ? "MMM d, yyyy" : "MMM d"
  let displayComps = DateComponents(year: dc.year ?? year, month: month, day: day)
  let displayStr = cal.date(from: displayComps).map { fmt.string(from: $0) } ?? "\(month)/\(day)"

  let days = nextDate.flatMap { cal.dateComponents([.day], from: startToday, to: $0).day }
  return (displayStr, days)
}

func ensureAuthorized(_ store: CNContactStore) -> (Bool, String) {
  let status = CNContactStore.authorizationStatus(for: .contacts)
  switch status {
  case .authorized:
    return (true, "authorized")
  case .notDetermined:
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    store.requestAccess(for: .contacts) { ok, _ in
      granted = ok
      sem.signal()
    }
    sem.wait()
    return (granted, granted ? "authorized" : "denied")
  case .denied:
    return (false, "denied")
  case .restricted:
    return (false, "restricted")
  @unknown default:
    return (false, "denied")
  }
}

func fetchAllContacts(_ store: CNContactStore, includeNotes: Bool) -> [ContactRecord] {
  var keys: [CNKeyDescriptor] = [
    CNContactIdentifierKey as CNKeyDescriptor,
    CNContactGivenNameKey as CNKeyDescriptor,
    CNContactFamilyNameKey as CNKeyDescriptor,
    CNContactMiddleNameKey as CNKeyDescriptor,
    CNContactNicknameKey as CNKeyDescriptor,
    CNContactOrganizationNameKey as CNKeyDescriptor,
    CNContactJobTitleKey as CNKeyDescriptor,
    CNContactPhoneNumbersKey as CNKeyDescriptor,
    CNContactEmailAddressesKey as CNKeyDescriptor,
    CNContactPostalAddressesKey as CNKeyDescriptor,
    CNContactRelationsKey as CNKeyDescriptor,
    CNContactBirthdayKey as CNKeyDescriptor,
    CNContactThumbnailImageDataKey as CNKeyDescriptor,
    CNContactFormatter.descriptorForRequiredKeys(for: .fullName)
  ]
  if includeNotes {
    keys.append(CNContactNoteKey as CNKeyDescriptor)
  }

  let meId: String? = (try? store.unifiedMeContactWithKeys(toFetch: [CNContactIdentifierKey as CNKeyDescriptor]))?.identifier

  var out: [ContactRecord] = []
  let req = CNContactFetchRequest(keysToFetch: keys)
  req.sortOrder = .userDefault

  do {
    try store.enumerateContacts(with: req) { c, _ in
      let full = CNContactFormatter.string(from: c, style: .fullName) ?? ""
      let displayName = !full.isEmpty ? full : (!c.organizationName.isEmpty ? c.organizationName : c.nickname)

      let phones = c.phoneNumbers.map {
        LabeledValue(label: cleanLabel($0.label), value: $0.value.stringValue)
      }
      let emails = c.emailAddresses.map {
        LabeledValue(label: cleanLabel($0.label), value: String($0.value))
      }
      let addresses = c.postalAddresses.map { addr -> AddressValue in
        let p = addr.value
        let formatted = CNPostalAddressFormatter.string(from: p, style: .mailingAddress)
          .replacingOccurrences(of: "\n", with: ", ")
        return AddressValue(
          label: cleanLabel(addr.label),
          formatted: formatted,
          street: p.street,
          city: p.city,
          state: p.state,
          postalCode: p.postalCode,
          country: p.country
        )
      }
      let relations = c.contactRelations.map {
        LabeledValue(label: cleanLabel($0.label), value: $0.value.name)
      }
      let (bdayStr, bdayDays) = computeDaysUntilBirthday(c.birthday)
      let noteVal: String? = includeNotes && c.isKeyAvailable(CNContactNoteKey) ? (c.note.isEmpty ? nil : c.note) : nil
      let thumb: String? = c.thumbnailImageData.map { "data:image/jpeg;base64," + $0.base64EncodedString() }

      out.append(ContactRecord(
        id: c.identifier,
        fullName: displayName,
        givenName: c.givenName,
        familyName: c.familyName,
        nickname: c.nickname,
        organization: c.organizationName,
        jobTitle: c.jobTitle,
        phones: phones,
        emails: emails,
        addresses: addresses,
        relations: relations,
        birthday: bdayStr,
        birthdayDaysUntil: bdayDays,
        note: noteVal,
        thumbnailBase64: thumb,
        isMe: c.identifier == meId
      ))
    }
  } catch {
    // Fallback without notes if macOS blocks CNContactNoteKey without entitlement
    if includeNotes {
      return fetchAllContacts(store, includeNotes: false)
    }
  }
  return out
}

func addContact(_ store: CNContactStore, name: String, phone: String, email: String?) -> OutputPayload {
  let parts = name.split(separator: " ", maxSplits: 1).map(String.init)
  let c = CNMutableContact()
  c.givenName = parts.first ?? name
  if parts.count > 1 { c.familyName = parts[1] }
  if !phone.isEmpty {
    c.phoneNumbers = [CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: phone))]
  }
  if let email = email, !email.isEmpty {
    c.emailAddresses = [CNLabeledValue(label: CNLabelHome, value: email as NSString)]
  }
  let req = CNSaveRequest()
  req.add(c, toContainerWithIdentifier: nil)
  do {
    try store.execute(req)
    return OutputPayload(ok: true, status: "created", message: "Contact saved.", contacts: [])
  } catch {
    return OutputPayload(ok: false, status: "error", message: error.localizedDescription, contacts: [])
  }
}

func updateContactPhone(_ store: CNContactStore, id: String, phone: String) -> OutputPayload {
  let keys: [CNKeyDescriptor] = [
    CNContactIdentifierKey as CNKeyDescriptor,
    CNContactGivenNameKey as CNKeyDescriptor,
    CNContactFamilyNameKey as CNKeyDescriptor,
    CNContactPhoneNumbersKey as CNKeyDescriptor
  ]
  do {
    let existing = try store.unifiedContact(withIdentifier: id, keysToFetch: keys)
    guard let mut = existing.mutableCopy() as? CNMutableContact else {
      return OutputPayload(ok: false, status: "error", message: "Could not edit contact.", contacts: [])
    }
    var list = mut.phoneNumbers
    if list.isEmpty {
      list.append(CNLabeledValue(label: CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: phone)))
    } else {
      list[0] = CNLabeledValue(label: list[0].label ?? CNLabelPhoneNumberMobile, value: CNPhoneNumber(stringValue: phone))
    }
    mut.phoneNumbers = list
    let req = CNSaveRequest()
    req.update(mut)
    try store.execute(req)
    return OutputPayload(ok: true, status: "updated", message: "Contact updated.", contacts: [])
  } catch {
    return OutputPayload(ok: false, status: "error", message: error.localizedDescription, contacts: [])
  }
}

func deleteContact(_ store: CNContactStore, id: String) -> OutputPayload {
  let keys: [CNKeyDescriptor] = [CNContactIdentifierKey as CNKeyDescriptor]
  do {
    let existing = try store.unifiedContact(withIdentifier: id, keysToFetch: keys)
    guard let mut = existing.mutableCopy() as? CNMutableContact else {
      return OutputPayload(ok: false, status: "error", message: "Could not delete contact.", contacts: [])
    }
    let req = CNSaveRequest()
    req.delete(mut)
    try store.execute(req)
    return OutputPayload(ok: true, status: "deleted", message: "Contact deleted.", contacts: [])
  } catch {
    return OutputPayload(ok: false, status: "error", message: error.localizedDescription, contacts: [])
  }
}

let args = CommandLine.arguments
let cmd = args.count > 1 ? args[1] : "list"
let store = CNContactStore()

if cmd == "status" {
  let st = CNContactStore.authorizationStatus(for: .contacts)
  let name: String
  switch st {
  case .authorized: name = "authorized"
  case .notDetermined: name = "not_determined"
  case .denied: name = "denied"
  case .restricted: name = "restricted"
  @unknown default: name = "denied"
  }
  writeJSON(OutputPayload(ok: st == .authorized, status: name, message: nil, contacts: []))
  exit(0)
}

let (ok, authStatus) = ensureAuthorized(store)
if !ok {
  writeJSON(OutputPayload(
    ok: false,
    status: authStatus,
    message: "JARVIS needs macOS Contacts permission to look up your contacts locally. Enable it in System Settings > Privacy & Security > Contacts.",
    contacts: []
  ))
  exit(0)
}

switch cmd {
case "list":
  let contacts = fetchAllContacts(store, includeNotes: true)
  writeJSON(OutputPayload(ok: true, status: "authorized", message: nil, contacts: contacts))
case "add":
  let name = args.count > 2 ? args[2] : ""
  let phone = args.count > 3 ? args[3] : ""
  let email = args.count > 4 ? args[4] : nil
  writeJSON(addContact(store, name: name, phone: phone, email: email))
case "update-phone":
  let id = args.count > 2 ? args[2] : ""
  let phone = args.count > 3 ? args[3] : ""
  writeJSON(updateContactPhone(store, id: id, phone: phone))
case "delete":
  let id = args.count > 2 ? args[2] : ""
  writeJSON(deleteContact(store, id: id))
default:
  writeJSON(OutputPayload(ok: false, status: "error", message: "Unknown command", contacts: []))
}
