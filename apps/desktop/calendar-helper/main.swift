// The app's door to the macOS calendar (ADR-044): one JSON command on stdin, one JSON answer on stdout.
// iCloud, Google and Exchange accounts added in System Settings all appear here; no tokens pass through the app.
import EventKit
import Foundation

let store = EKEventStore()
func reply(_ value: Any) -> Never {
  FileHandle.standardOutput.write(try! JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]))
  exit(0)
}
func fail(_ code: String, _ message: String) -> Never { reply(["error": ["code": code, "message": message]]) }
func access() -> String {
  switch EKEventStore.authorizationStatus(for: .event) {
  case .fullAccess: return "granted"
  case .notDetermined: return "notDetermined"
  default: return "denied"
  }
}

let input = (try? JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile())) as? [String: Any] ?? [:]
let command = input["command"] as? String ?? ""
let string = { (key: String) -> String in input[key] as? String ?? "" }
let date = { (key: String) -> Date in Date(timeIntervalSince1970: ((input[key] as? NSNumber)?.doubleValue ?? 0) / 1000) }
let ms = { (value: Date) -> Int64 in Int64((value.timeIntervalSince1970 * 1000).rounded()) }
let blockPrefix = "commandcenter://block/"

let day = DateFormatter()
day.locale = Locale(identifier: "en_US_POSIX")
day.dateFormat = "yyyy-MM-dd"

func describe(_ e: EKEvent) -> [String: Any] {
  let url = e.url?.absoluteString ?? ""
  var out: [String: Any] = [
    "id": e.eventIdentifier ?? "", "calendarId": e.calendar.calendarIdentifier, "title": e.title ?? "",
    "startAt": ms(e.startDate), "endAt": ms(e.endDate), "repeats": e.hasRecurrenceRules,
    "blockId": url.hasPrefix(blockPrefix) ? String(url.dropFirst(blockPrefix.count)) : NSNull(),
  ]
  // An all-day event ends inside its last day; the app wants the first day after.
  out["startDate"] = e.isAllDay ? day.string(from: e.startDate) : NSNull()
  out["endDate"] = e.isAllDay ? day.string(from: Calendar.current.date(byAdding: .day, value: 1, to: e.endDate)!) : NSNull()
  return out
}

if command == "access" { reply(["access": access()]) }
if command == "request" {
  let done = DispatchSemaphore(value: 0)
  store.requestFullAccessToEvents { _, _ in done.signal() }
  done.wait()
  reply(["access": access()])
}
if access() != "granted" { fail("denied", "Brak dostępu do kalendarza") }

if command == "calendars" {
  reply(store.calendars(for: .event).map { c in
    ["id": c.calendarIdentifier, "title": c.title, "account": c.source?.title ?? "", "writable": c.allowsContentModifications, "exchange": c.source?.sourceType == .exchange] as [String: Any]
  })
}
if command == "events" {
  let ids = Set(input["calendarIds"] as? [String] ?? [])
  let calendars = store.calendars(for: .event).filter { ids.contains($0.calendarIdentifier) }
  if calendars.isEmpty { reply([Any]()) }
  reply(store.events(matching: store.predicateForEvents(withStart: date("from"), end: date("to"), calendars: calendars)).map(describe))
}
if command == "get" {
  if let e = store.event(withIdentifier: string("id")) { reply(describe(e)) }
  reply(NSNull())
}
if command == "save" {
  guard let calendar = store.calendar(withIdentifier: string("calendarId")), calendar.allowsContentModifications else { fail("readonly", "Do tego kalendarza nie można pisać") }
  let existing = input["id"] is String ? store.event(withIdentifier: string("id")) : nil
  if input["id"] is String && existing == nil { fail("gone", "Nie ma już tego wydarzenia") }
  let event = existing ?? EKEvent(eventStore: store)
  if existing == nil { event.calendar = calendar }
  event.title = string("title")
  event.startDate = date("startAt")
  event.endDate = date("endAt")
  event.url = URL(string: blockPrefix + string("blockId"))
  if input["alarm"] as? Bool == true && !event.hasAlarms { event.addAlarm(EKAlarm(relativeOffset: 0)) }
  do { try store.save(event, span: .thisEvent, commit: true) } catch { fail("save", error.localizedDescription) }
  reply(describe(event))
}
if command == "remove" {
  if let e = store.event(withIdentifier: string("id")) {
    do { try store.remove(e, span: .thisEvent, commit: true) } catch { fail("remove", error.localizedDescription) }
  }
  reply(["removed": true])
}
fail("unknown", "Unknown command")
