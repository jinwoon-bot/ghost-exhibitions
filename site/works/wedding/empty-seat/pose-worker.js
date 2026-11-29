let landmarker;
const resource = path => new URL(`../../../shared/mediapipe/${path}`, self.location.href).href;

self.onmessage = async ({data}) => {
  if (data.type === 'init') {
    try {
      const {CameraLight} = await import('../lib/camera-light.mjs');
      self.light = new CameraLight();
      importScripts(resource('vendor/vision_bundle.js'));
      const vision = self.Vision || self.vision;
      const files = await vision.FilesetResolver.forVisionTasks(resource('vendor/wasm'));
      landmarker = await vision.PoseLandmarker.createFromOptions(files, {
        baseOptions: {modelAssetPath: resource('models/pose_landmarker_lite.task'), delegate: 'CPU'},
        runningMode: 'VIDEO', numPoses: 3, minPoseDetectionConfidence: .38,
        minPosePresenceConfidence: .38, minTrackingConfidence: .40,
      });
      self.postMessage({type: 'ready'});
    } catch (error) {
      self.postMessage({type: 'error', message: error.message});
    }
    return;
  }
  if (data.type === 'frame') {
    try {
      const {input, unusable} = self.light.prepare(data.bitmap);
      const poses = unusable ? [] : landmarker.detectForVideo(input, data.source).landmarks;
      self.postMessage({type: 'pose', source: data.source, poses});
    } catch (error) {
      self.postMessage({type: 'frame-error', message: error.message});
    } finally {
      data.bitmap.close();
    }
  }
};
