"""Exercise Google's document-scanner UI on a networked Android emulator with Play services."""
import argparse
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageOps
import uiautomator2 as u2

APP = 'com.briangitau.workouttimer'
OUT = Path('scan-evidence')
OUT.mkdir(exist_ok=True)


def adb(*args):
    return subprocess.run(['adb', *map(str, args)], capture_output=True, check=True).stdout


def picture(path):
    with Image.open(path) as img:
        grey = np.array(ImageOps.grayscale(ImageOps.exif_transpose(img)).resize((400, 400)))
    interior = grey[24:-24, 24:-24]
    dark = interior < 120
    # Count distinct long, straight table rules. Text alone will not pass.
    def rules(axis):
        active = dark.mean(axis=axis) > .55
        return int(np.count_nonzero(active & ~np.r_[False, active[:-1]]))
    return float((grey > 170).mean()), max(rules(0), rules(1))


def make_fixture(path):
    page = Image.new('RGB', (720, 960), (249, 247, 238))
    draw = ImageDraw.Draw(page)
    draw.text((60, 55), 'WORKOUT TRACKER', fill='#152324', font_size=45)
    draw.text((60, 122), 'Friday   /   Week 4', fill='#253a3b', font_size=22)
    for x in [60, 330, 450, 565, 660]:
        draw.line((x, 202, x, 830), fill='#253033', width=4)
    for n in range(12):
        y = 202 + n * 57
        draw.line((60, y, 660, y), fill='#253033', width=5)
        if n < 11:
            draw.text((73, y + 13), 'Exercise ' + str(n + 1), fill='#17252b', font_size=22)
            draw.text((345, y + 13), '12 reps', fill='#243630', font_size=20)
    corners = [(246, 60), (930, 243), (817, 1015), (119, 892)]
    matrix, values = [], []
    for (x,y),(u,v) in zip(corners, [(0,0),(720,0),(720,960),(0,960)]):
        matrix += [[x,y,1,0,0,0,-u*x,-u*y], [0,0,0,x,y,1,-v*x,-v*y]]
        values += [u,v]
    coeffs = np.linalg.solve(np.array(matrix), np.array(values))
    image = page.transform((1100,1080), Image.Transform.PERSPECTIVE, coeffs,
                           Image.Resampling.BICUBIC, fillcolor=(41,59,66))
    image.save(path, quality=94)
    assert picture(path)[0] < .65


def tree():
    xml = d.dump_hierarchy(compressed=False)
    (OUT/'last-ui.xml').write_text(xml)
    return ET.fromstring(xml)


def match(root, pattern, resource=False):
    regex = re.compile(pattern, re.I)
    for n in root.iter('node'):
        attrs = ['resource-id'] if resource else ['content-desc','text']
        if not any(regex.search(n.get(k, '')) for k in attrs):
            continue
        nums = list(map(int,re.findall(r'\d+', n.get('bounds',''))))
        if len(nums) == 4 and nums[2] > nums[0] and nums[3] > nums[1]:
            return nums
    return None


def click(bounds):
    d.click((bounds[0]+bounds[2])//2, (bounds[1]+bounds[3])//2)
    time.sleep(1)


def tap(pattern, timeout=15, resource=False):
    until=time.monotonic()+timeout
    while time.monotonic() < until:
        bounds = match(tree(),pattern,resource)
        if bounds:
            click(bounds)
            return
        time.sleep(.6)
    raise AssertionError('Missing native control: '+pattern)


def shot(label):
    (OUT / (label+'.png')).write_bytes(adb('exec-out','screencap','-p'))
    (OUT / (label+'.xml')).write_text(d.dump_hierarchy(compressed=False))


def make_camera_fixture(path):
    # The Android back sensor center-crops the host image for its portrait preview.
    # Leave desk around all four corners so the entire sheet can enter the viewfinder.
    source = OUT / 'fixture-page.jpg'
    make_fixture(source)
    with Image.open(source) as page:
        desk = Image.new('RGB', (2048, 2048), (41, 59, 66))
        # The portrait sensor reads the left part of the landscape host image.
        # The viewfinder calibration places the sheet's centre at x=25% of the source.
        desk.paste(page, (0, (desk.height - page.height)//2))
        desk.resize((1280,1280), Image.Resampling.LANCZOS).save(path)


def photograph_with_scanner():
    for attempt in range(3):
        tap('^Scan tracker page$')
        deadline = time.monotonic() + 90
        viewfinder_at = None
        fired = False
        preview_logged = False
        previous_screen = None
        provider_seen = False
        while time.monotonic() < deadline:
            root = tree()
            screen = [(n.get('text') or n.get('content-desc')) for n in root.iter('node')
                      if (n.get('text') or n.get('content-desc')) and 'systemui' not in n.get('package', '')]
            if screen[:5] != previous_screen:
                print('Scanner UI:', screen[:5], flush=True)
                previous_screen = screen[:5]
            if match(root, 'Downloading updates to Google Play services|Something went wrong|Position document in frame') or match(root, r':id/camera_view_finder_fragment$', True):
                provider_seen = True
            if provider_seen and match(root, '^WORKOUT COMPLETE$'):
                shot('provider-return-' + str(attempt + 1))
                assert not fired, 'Scanner dismissed after the shutter without offering a review'
                print('Play services closed its viewfinder before capture. Reopening from the intact completion screen.', flush=True)
                time.sleep(8)
                break
            if match(root, '^Document scanner unavailable$'):
                shot('provider-unavailable')
                tap('^Cancel$')
                time.sleep(12)
                break
            if match(root, r':id/scan_done_button$', True):
                return
            shutter = match(root, r':id/capture_button$', True)
            if shutter:
                if viewfinder_at is None:
                    shot('live-camera-viewfinder')
                    viewfinder_at = time.monotonic()
                elapsed = time.monotonic() - viewfinder_at
                if not preview_logged and elapsed > 3:
                    shot('framed-live-page')
                    preview_logged = True
                if not fired and elapsed > 18 and d(resourceIdMatches=r'.*:id/capture_button').info.get('enabled', False):
                    shot('camera-before-shutter')
                    click(shutter)
                    fired = True
                    tap_review = d(resourceIdMatches=r'.*:id/scan_done_button')
                    if tap_review.wait(timeout=12):
                        return
            intro = match(root, '^(while using the app|only this time|continue|i agree|got it|allow)$')
            if intro:
                click(intro)
            time.sleep(.4)
        else:
            shot('camera-trouble')
            raise AssertionError('The scanner camera did not produce a page preview')
    raise AssertionError('Google Play services scanner did not become available')


def start_tuesday():
    # Use the normal buttons from the first set through completion on a Play Store image.
    for _ in range(12):
        start = match(tree(), '^Start tuesday workout$')
        if start:
            click(start)
            break
        d.swipe(500, 1450, 500, 550, .4)
    else:
        raise AssertionError('Could not start the Tuesday workout')
    until = time.monotonic() + 30
    while time.monotonic() < until:
        root = tree()
        skip = match(root, '^Not now$')
        done = match(root, '^Done$')
        if skip:
            click(skip)
        elif done:
            click(done)
            return
        time.sleep(.4)
    raise AssertionError('The installed 1.3.0 workout did not reach its first set')


def finish_workout():
    until = time.monotonic() + 160
    sets = 1
    while time.monotonic() < until:
        root = tree()
        if match(root, '^Scan tracker page$'):
            assert sets == 14, sets
            shot('finished-workout')
            return
        button = match(root, '^Not now$|^Skip break$|^Skip setup$')
        if not button:
            button = match(root, '^Done$')
            if button:
                sets += 1
        if button:
            click(button)
        else:
            time.sleep(.4)
    raise AssertionError('The final set did not lead to the completion screen')


def run(apk):
    make_fixture(OUT/'skewed-source.jpg')
    print('Original coverage/rules:',picture(OUT/'skewed-source.jpg'),flush=True)
    old = next(Path('baseline').glob('*.apk'))
    print(adb('install',old).decode(),flush=True)
    adb('shell','svc','wifi','enable')
    adb('shell','svc','data','enable')
    adb('shell','wm','dismiss-keyguard')
    adb('shell','mkdir','-p','/sdcard/Pictures')
    adb('shell','pm','grant',APP,'android.permission.POST_NOTIFICATIONS')
    adb('shell','am','start','-W','-n',APP+'/.MainActivity')
    start_tuesday()
    assert d(text='SKIP BREAK').wait(timeout=15)
    print(adb('install','-r',apk).decode(), flush=True)
    adb('shell','am','start','-W','-n',APP+'/.MainActivity')
    assert d(text='SKIP BREAK').wait(timeout=25), '1.3.1 lost the first set from 1.3.0'
    print('In-place update retained the first set taken on 1.3.0.', flush=True)
    finish_workout()
    photograph_with_scanner()

    saw_review=False
    deadline=time.monotonic()+65
    while time.monotonic()<deadline:
        root=tree()
        if match(root,'^Tracker photo attached$'):
            break
        if match(root,r'crop|rotate|review|edit scan') and not saw_review:
            shot('scanner-review')
            saw_review=True
        confirm=match(root,r'^(done|save|finish|use scan|use photo|select|add|confirm|next|keep scan)(\s*\(1\))?$')
        if confirm:
            click(confirm)
        else:
            time.sleep(.7)
    else:
        shot('scanner-result')
        raise AssertionError('Scan did not return a confirmed page to the app')
    assert saw_review, 'The scanner skipped the camera page review'
    tap('^OK$')
    tap('^Back$')
    tap('^History$')
    row = d(resourceIdMatches=r'.*history-session-.+')
    assert row.wait(timeout=15) and row.count == 1
    row.click()
    for _ in range(9):
        button = match(tree(), '^View tracker photo$')
        if button:
            click(button)
            break
        d.swipe(500, 1450, 500, 550, .4)
    else:
        raise AssertionError('The finished workout did not contain the photographed page')
    shot('camera-page-in-history')
    tap('^Close photo$')
    print('Scanner returned a reviewed image from workout completion.',flush=True)

    query=adb('shell','content','query','--uri','content://media/external/images/media',
              '--projection','_display_name:relative_path:is_pending').decode()
    rows=[line for line in query.splitlines() if 'relative_path=Pictures/Workout Tracker ' in line and 'is_pending=0' in line]
    assert len(rows)==1, rows
    name=re.search(r'_display_name=([^,]+)',rows[0]).group(1)
    folder=re.search(r'relative_path=([^,]+)',rows[0]).group(1)
    out=OUT/'saved-scan.jpg'
    adb('pull','/sdcard/'+folder+name,out)
    bright,rules=picture(out)
    print('Saved scan coverage/rules:',bright,rules,flush=True)
    assert bright>.78 and rules>=6, 'Saved page still contains the desk or a skewed table'
    print('Real SDK scan passed. Approved cropped and straightened JPEG found in the monthly phone album.',flush=True)


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('apk')
    args=parser.parse_args()
    d=u2.connect()
    d.jsonrpc.setConfigurator({'waitForIdleTimeout': 0, 'waitForSelectorTimeout': 0})
    with (OUT/'android-camera-events.log').open('wb') as log:
        recorder = subprocess.Popen(['adb','logcat','-v','threadtime','ActivityTaskManager:I','ActivityManager:I',
                                     'AndroidRuntime:E','CameraService:I','CameraX:I','ReactNativeJS:I','*:S'],stdout=log)
    try:
        run(args.apk)
    finally:
        recorder.terminate()
        try:
            (OUT/'crashes.log').write_bytes(adb('logcat','-b','crash','-d'))
            shot('last-screen')
            (OUT/'logcat.txt').write_bytes(adb('logcat','-d','-t','2000'))
        except Exception as e:
            print('Diagnostic capture:',e,flush=True)
