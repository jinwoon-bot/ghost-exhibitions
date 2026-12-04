import assert from "node:assert/strict";
import { CameraInput } from "../site/works/ghost-crowd/src/camera.js";
import { defaults, sanitizeSettings } from "../site/works/ghost-crowd/src/operator-settings.js";

class Track extends EventTarget {
  label = "USB test webcam";
  readyState = "live";
  stopped = false;
  stop() { this.stopped = true; }
  getSettings() { return { width: 1280, height: 720, frameRate: 30 }; }
}

const makeStream = (track) => ({ getTracks: () => [track], getVideoTracks: () => [track] });
const video = { srcObject: null, async play() {} };
const events = [];
const requests = [];
const builtin = new Track();
const usb = new Track();
const media = {
  async enumerateDevices() {
    return [{ kind: "audioinput" }, { kind: "videoinput", deviceId: "builtin" }, { kind: "videoinput", deviceId: "usb" }];
  },
  async getUserMedia(request) {
    requests.push(request);
    if (request.video.deviceId?.exact === "missing") throw new DOMException("", "NotFoundError");
    if (request.video.deviceId?.exact === "usb" && "width" in request.video) throw new DOMException("", "OverconstrainedError");
    return makeStream(request.video.deviceId?.exact === "usb" ? usb : builtin);
  },
};
const camera = new CameraInput(video, (info) => events.push(info), media);
assert.deepEqual((await camera.devices()).map((device) => device.deviceId), ["builtin", "usb"]);
assert.equal(await camera.start({ cameraId: "missing", cameraWidth: 1280, cameraFps: 30 }), true);
assert.equal(events.at(-1).fallback, true);
assert.equal(requests.at(-1).video, true);
assert.equal(await camera.start({ cameraId: "usb", cameraWidth: 1280, cameraFps: 30 }), true);
assert.equal(builtin.stopped, true);
assert.deepEqual(requests.at(-1), { audio: false, video: { deviceId: { exact: "usb" } } });
assert.equal(events.at(-1).settings.width, 1280);
usb.dispatchEvent(new Event("ended"));
assert.equal(camera.status, "disconnected");
assert.equal(camera.enabled, true);
assert.equal(video.srcObject, null);

const delayed = new Track();
let grant;
media.getUserMedia = () => new Promise((resolve) => { grant = resolve; });
const pending = camera.start(defaults);
camera.stop();
grant(makeStream(delayed));
assert.equal(await pending, false);
assert.equal(delayed.stopped, true);
assert.equal(camera.status, "off");

media.getUserMedia = async () => { throw new DOMException("", "NotAllowedError"); };
assert.equal(await camera.start(defaults), false);
assert.equal(events.at(-1).error, "NotAllowedError");
assert.equal(video.srcObject, null);
assert.equal(sanitizeSettings({ cropTop: 99, waveSeconds: -1, cameraFps: 999 }).cropTop, 40);
assert.equal(sanitizeSettings({ waveSeconds: -1, cameraFps: 999 }).waveSeconds, 2);
assert.equal(sanitizeSettings({ cameraFps: 999 }).cameraFps, defaults.cameraFps);
console.log("Camera selection, fallback, disconnection, stale requests, and settings verified.");
