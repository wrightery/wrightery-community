"""Only a worker-created, mono 16 kHz WAV is passed to the offline recognizer."""
import json
import os
import sys
from faster_whisper import WhisperModel

model = WhisperModel(os.environ.get("VIDEO_SPEECH_MODEL", "small"), device="cpu",
                     compute_type="int8", cpu_threads=2, local_files_only=True)
segments, info = model.transcribe(sys.argv[1], word_timestamps=True, beam_size=3,
                                  condition_on_previous_text=False, vad_filter=True,
                                  vad_parameters={"min_silence_duration_ms": 450})
words = []
last = 0
for segment in segments:
    for w in segment.words or []:
        start = max(last, round(w.start * 1000))
        end = min(int(sys.argv[2]), round(w.end * 1000))
        if end > start and w.word.strip():
            words.append(dict(start=start, end=end, text=w.word))
            last = end
print(json.dumps(words, ensure_ascii=False))
