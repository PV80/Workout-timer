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


def open_scanner_gallery():
    # Play services delivers its own UI and can need a first-use module download.
    for attempt in range(3):
        tap('^Scan tracker page$')
        deadline=time.monotonic()+90
        while time.monotonic() < deadline:
            root=tree()
            if match(root,'^Document scanner unavailable$'):
                shot('provider-unavailable')
                tap('^Cancel$')
                print('SDK preparation unavailable on attempt',attempt+1,flush=True)
                time.sleep(12)
                break
            gallery = match(root,r'^(import|gallery|photos|choose from gallery)$|import.*(gallery|photo|image)|select.*(from gallery)') or match(root,r':id/[^/]*(gallery|import)[^/]*$',True)
            if gallery:
                shot('scanner-viewfinder')
                click(gallery)
                return
            intro=match(root,'^(while using the app|only this time|continue|i agree|got it|start scanning|allow)$')
            if intro:
                click(intro)
            else:
                time.sleep(.7)
        else:
            shot('scanner-startup')
            raise AssertionError('SDK did not reach a usable viewfinder')
    raise AssertionError('Google Play services could not supply a scanner to this emulator')


def finish_workout():
    # Use the normal buttons from the first set through completion on a Play Store image.
    for _ in range(12):
        start = match(tree(), '^Start tuesday workout$')
        if start:
            click(start)
            break
        d.swipe(500, 1450, 500, 550, .4)
    else:
        raise AssertionError('Could not start the Tuesday workout')
    until = time.monotonic() + 160
    sets = 0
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
    print(adb('install','-r',apk).decode(),flush=True)
    adb('shell','svc','wifi','enable')
    adb('shell','svc','data','enable')
    adb('shell','wm','dismiss-keyguard')
    adb('shell','mkdir','-p','/sdcard/Pictures')
    target='/sdcard/Pictures/scanner-angled-fixture.jpg'
    adb('push',OUT/'skewed-source.jpg',target)
    adb('shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+target)
    adb('shell','pm','grant',APP,'android.permission.POST_NOTIFICATIONS')
    adb('shell','am','start','-W','-n',APP+'/.MainActivity')
    finish_workout()
    open_scanner_gallery()

    deadline=time.monotonic()+30
    while time.monotonic()<deadline:
        root=tree()
        thumb = match(root, r':id/(icon_thumbnail|photopicker_item_thumbnail|thumbnail)$', True)
        thumb = thumb or match(root,r'^photo taken|^scanner-angled-fixture')
        if thumb:
            click(thumb)
            break
        time.sleep(.6)
    else:
        shot('picker')
        raise AssertionError('Fixture absent from scanner gallery picker')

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
    tap('^OK$')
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
    try:
        run(args.apk)
    finally:
        try:
            shot('last-screen')
            (OUT/'logcat.txt').write_bytes(adb('logcat','-d','-t','2000'))
        except Exception as e:
            print('Diagnostic capture:',e,flush=True)
