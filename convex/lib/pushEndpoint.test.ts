import { parse } from "node:url";
import { describe, expect, it } from "vitest";
import { isAllowedPushEndpoint } from "./pushEndpoint";

describe("isAllowedPushEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:443/wp/abc",
    "https://web.push.apple.com/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
    "https://fcm.googleapis.com/fcm/send/a:b-c_d@evil.example?x=1#y",
  ])("allows %s, and web-push (url.parse) contacts the same host", url => {
    expect(isAllowedPushEndpoint(url)).toBe(true);
    expect(parse(url).hostname).toBe(new URL(url).hostname);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://127.0.0.1/x",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/x",
    "https://[::1]/x",
    "https://fcm.googleapis.com:8443/x",
    "https://user:pw@fcm.googleapis.com/x",
    "https://fcm.googleapis.com.evil.com/x",
    "https://evilfcm.googleapis.com/x",
    "https://push.apple.com.evil.com/x",
    "https://evil.com/?h=fcm.googleapis.com",
    "https://notify.windows.com/x",
    "https://evil.com#@fcm.googleapis.com",
    // Addresses url.parse() (web-push) and new URL() read differently.
    "https://attacker.example;.push.apple.com/x",
    "https://attacker.example{.push.apple.com/x",
    "https://127.0.0.1;.notify.windows.com/x",
    "https:fcm.googleapis.com/x",
    "https:/fcm.googleapis.com/x",
    `https://${"a.".repeat(130)}push.apple.com/x`,
    // Unusual spellings that real browsers never send.
    "https://@fcm.googleapis.com/x",
    "https://user@fcm.googleapis.com/x",
    "https://evil.example\\@fcm.googleapis.com/x",
    "https://evil.example\\.push.apple.com/x",
    "https:\\\\fcm.googleapis.com\\x",
    "https://fcm.googleapis.com/x\\y",
    "https://fcm.goog\tleapis.com/x",
    "https://fcm.googleapis.com/x\r\ny",
    " https://fcm.googleapis.com/x",
    "https://FCM.googleapis.com/x",
    "HTTPS://fcm.googleapis.com/x",
    "https://fcm.googleapis.com./x",
    "https://web.push.apple.com./x",
    "https://fcm%2Egoogleapis.com/x",
    "https://f\u00e9.push.apple.com/x",
    "https://fcm.googleapis.com",
    "https://fcm.googleapis.com?x",
    "https://fcm.googleapis.com:/x",
    "not a url",
    "",
  ])("rejects %s", url => expect(isAllowedPushEndpoint(url)).toBe(false));
});
