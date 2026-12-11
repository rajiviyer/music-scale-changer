/**
 * In-browser video export: records the <video> picture together with the
 * pitch-shifted audio coming out of the Web Audio graph, in real time.
 */

const MIME_CANDIDATES: Array<{ mimeType: string; extension: 'mp4' | 'webm' }> = [
  { mimeType: 'video/mp4;codecs=avc1.640028,mp4a.40.2', extension: 'mp4' },
  { mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', extension: 'mp4' },
  { mimeType: 'video/mp4', extension: 'mp4' },
  { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
  { mimeType: 'video/webm', extension: 'webm' },
];

const VIDEO_BITS_PER_SECOND = 6_000_000;
const AUDIO_BITS_PER_SECOND = 192_000;

function pickMimeType(): { mimeType: string; extension: 'mp4' | 'webm' } {
  const match = MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate.mimeType));
  if (!match) {
    throw new Error('This browser cannot record video. Update Chrome and try again.');
  }
  return match;
}

export class VideoRecording {
  readonly mimeType: string;
  readonly extension: 'mp4' | 'webm';
  onFinished: ((blob: Blob) => void) | null = null;

  private readonly recorder: MediaRecorder;
  private readonly chunks: Blob[] = [];
  private readonly videoTracks: MediaStreamTrack[];
  private readonly audioDestination: MediaStreamAudioDestinationNode;
  private readonly audioSource: AudioNode;
  private discarded = false;

  constructor(video: HTMLVideoElement, audioContext: AudioContext, processedAudio: AudioNode) {
    const captureStream = (video as HTMLVideoElement & { captureStream?: () => MediaStream }).captureStream;
    if (!captureStream) {
      throw new Error('This browser cannot capture the video picture.');
    }

    this.videoTracks = captureStream.call(video).getVideoTracks();
    if (this.videoTracks.length === 0) {
      throw new Error('No video picture available to record (is the video playing?).');
    }

    this.audioSource = processedAudio;
    this.audioDestination = audioContext.createMediaStreamDestination();
    processedAudio.connect(this.audioDestination);

    const stream = new MediaStream([this.videoTracks[0]!, ...this.audioDestination.stream.getAudioTracks()]);
    const { mimeType, extension } = pickMimeType();
    this.mimeType = mimeType;
    this.extension = extension;

    this.recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
      audioBitsPerSecond: AUDIO_BITS_PER_SECOND,
    });
    this.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        this.chunks.push(event.data);
      }
    };
    this.recorder.onstop = () => {
      this.release();
      if (this.discarded) {
        return;
      }
      const type = this.mimeType.split(';')[0]!;
      this.onFinished?.(new Blob(this.chunks, { type }));
      this.chunks.length = 0;
    };
  }

  start(): void {
    this.recorder.start(1000);
  }

  /** Finish recording; `onFinished` receives the file. */
  stop(): void {
    if (this.recorder.state !== 'inactive') {
      this.recorder.stop();
    }
  }

  /** Stop and throw the recording away. */
  discard(): void {
    this.discarded = true;
    this.chunks.length = 0;
    if (this.recorder.state !== 'inactive') {
      this.recorder.stop();
    } else {
      this.release();
    }
  }

  private release(): void {
    for (const track of this.videoTracks) {
      track.stop();
    }
    try {
      this.audioSource.disconnect(this.audioDestination);
    } catch {
      // already disconnected
    }
  }
}
