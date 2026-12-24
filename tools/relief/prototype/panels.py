"""Export single phone panels for the report: each 3x screenshot as a 2x JPEG (780x1688),
and close-up crops at the phone's full 3x sharpness. Usage: panels.py [names...]"""
import sys, os
from PIL import Image
S = '/tmp/claude-0/s/032171818459/scratchpad/relief/shots/'; O = '/tmp/claude-0/s/032171818459/scratchpad/seafloor-report/img/p/'
CROPS = {'bb-piers': ('bay-bridge-heat-3x', (330, 900, 990, 1425)), 'tangier-close': ('tangier-heat-3x', (300, 900, 960, 1500)),
         'balt-piers': ('baltimore-heat-3x', (560, 1000, 1170, 1600)), 'bb-shore': ('bay-bridge-heat-3x', (0, 560, 700, 1200))}
def full(name):
    im = Image.open(S + name + '.png').convert('RGB').resize((780, 1688), Image.LANCZOS)
    im.save(O + name + '.jpg', quality=78, optimize=True, progressive=True)
def crop(key, opt):
    base, box = CROPS[key]
    Image.open(S + f'{base}-{opt}.png').convert('RGB').crop(box).save(O + f'{key}-{opt}.jpg', quality=80, optimize=True, progressive=True)
args = sys.argv[1:]
for a in args:
    if a.startswith('crop:'):
        _, key, opt = a.split(':'); crop(key, opt)
    else: full(a)
print('ok', len(args))
