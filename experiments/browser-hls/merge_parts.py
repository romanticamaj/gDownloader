"""Merge ordered MPEG-TS parts without resetting timestamps at each part boundary."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('directory', nargs='?', default='.')
    args = parser.parse_args()
    folder = Path(args.directory).resolve()
    state = json.loads((folder / 'progress.json').read_text())
    count = (state['segmentCount'] + state['groupSize'] - 1) // state['groupSize']
    names = [f'part-{i + 1:05d}.ts' for i in range(count)]
    for i, name in enumerate(names):
        record = state['completed'].get(str(i))
        file = folder / name
        if not record or not file.exists() or file.stat().st_size != record['bytes']:
            raise SystemExit(f'Incomplete or changed part: {name}')
    # Feed the parts in order as one continuous TS stream. The concat demuxer
    # (-f concat) can introduce small gaps at every grouped-part boundary, and the
    # concat protocol opens every part at once, exceeding open-file limits on long videos.
    with (folder / 'ffmpeg.log').open('w') as log:
        ffmpeg = subprocess.Popen(['ffmpeg', '-nostdin', '-n', '-v', 'warning', '-f', 'mpegts',
                                   '-i', 'pipe:0', '-c', 'copy', 'video.mp4'],
                                  cwd=folder, stdin=subprocess.PIPE, stdout=log, stderr=log)
        try:
            for name in names:
                with (folder / name).open('rb') as part:
                    shutil.copyfileobj(part, ffmpeg.stdin, 1024 * 1024)
            ffmpeg.stdin.close()
        except BrokenPipeError:
            pass
        if ffmpeg.wait() != 0:
            raise SystemExit('FFmpeg failed; see ffmpeg.log')
    probe = subprocess.run(['ffprobe', '-v', 'error', '-show_entries',
        'stream=codec_type,codec_name,width,height,duration:format=duration,size',
        '-of', 'json', 'video.mp4'], cwd=folder, capture_output=True, text=True, check=True)
    (folder / 'verification.json').write_text(probe.stdout)
    print(probe.stdout)
    print(folder / 'video.mp4')


if __name__ == '__main__':
    main()
