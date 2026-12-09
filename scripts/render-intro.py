"""Render the two packaged intro clips with Pillow (WebP support required).

Six capabilities, one per scene: inventory, monitoring, remote diagnosis,
DNS records, TLS certificates, and deployment. Keep the output under the
5 MiB media budget and inside the 16:9 detail-page card.
"""

import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT = 960, 540
FPS, SECONDS = 15, 24
INK, MUTED, BLUE, GREEN = '#f1f7ff', '#a8bed9', '#73b9ff', '#8ee3bb'
WARN, DANGER, PANEL = '#f2cb83', '#ff9c8a', '#112238'
COPY = {
    'zh': {
        'title': '轻量应用服务器专家', 'tagline': '用一句话，开始轻量云运维。', 'sample': '示例数据',
        'capabilities': ['实例盘点', '监控排障', '建站上线'],
        'labels': ['实例盘点', '监控与流量', '远程排障', '域名解析', '证书巡检', '部署上线'],
        'prompts': [
            '我广州和上海各有哪些实例？',
            'web-01 最近 24 小时的 CPU 和出带宽怎么样？',
            'web-01 有点慢，帮我看看磁盘和端口。',
            'example.com 为什么打不开？',
            '我的站点证书还有多久到期？',
            '帮我把 Node 应用部署到 web-01，用 3000 端口。',
        ],
        'states': ['运行中', '已关机', '运行中', '运行中'], 'summary': '4 台 · 1 台已关机',
        'filter': '已关机', 'regions': ['AP-GUANGZHOU', 'AP-SHANGHAI'],
        'metric': 'CPU 利用率', 'metric2': '公网出带宽', 'peak': '峰值 ', 'traffic': '流量包剩余 62%',
        'terminal': ['$ df -h', '$ ss -tlnp', '/dev/vda1  39G  36G  2.1G  95% /', 'LISTEN  *:80  nginx', '$ systemctl is-active nginx', 'active'],
        'diagnosis': '磁盘使用率 95%，建议清理 /var/log',
        'records': [('@', 'A', '192.0.2.99'), ('www', 'CNAME', 'example.com')],
        'expected': '期望 192.0.2.10', 'dnsResult': 'A 记录仍指向旧 IP，未指向 web-01',
        'certs': [('example.com', '23 天后到期', WARN), ('api.example.com', '已过期', DANGER)],
        'certResult': '1 张证书 23 天后到期，可提前续期',
        'checks': ['检查环境', '安装 Node.js', '启动服务', '验证 3000 端口'],
        'deployResult': 'HTTP/1.1 200 OK · 服务已就绪',
        'close': '连接腾讯云，开始你的第一次查询。',
        'safety': '只读查询直接执行；部署等写操作在对话中确认后执行。',
    },
    'en': {
        'title': 'Lighthouse Expert', 'tagline': 'Manage Lighthouse from a chat in DSH.', 'sample': 'SAMPLE DATA',
        'capabilities': ['Inventory', 'Diagnose', 'Deploy'],
        'labels': ['Inventory', 'Monitoring', 'Diagnosis', 'DNS records', 'Certificates', 'Deployment'],
        'prompts': [
            'What instances do I have in Guangzhou and Shanghai?',
            'How were CPU and outbound bandwidth for web-01 in the last 24 hours?',
            'web-01 feels slow. Check disk and listening ports.',
            'Why is example.com not opening?',
            'How long until my site certificates expire?',
            'Deploy this Node app to web-01 on port 3000.',
        ],
        'states': ['Running', 'Stopped', 'Running', 'Running'], 'summary': '4 instances · 1 stopped',
        'filter': 'Stopped', 'regions': ['AP-GUANGZHOU', 'AP-SHANGHAI'],
        'metric': 'CPU utilization', 'metric2': 'Outbound bandwidth', 'peak': 'PEAK ', 'traffic': 'Traffic pack 62% left',
        'terminal': ['$ df -h', '$ ss -tlnp', '/dev/vda1  39G  36G  2.1G  95% /', 'LISTEN  *:80  nginx', '$ systemctl is-active nginx', 'active'],
        'diagnosis': 'Disk usage 95% — clean up /var/log',
        'records': [('@', 'A', '192.0.2.99'), ('www', 'CNAME', 'example.com')],
        'expected': 'expected 192.0.2.10', 'dnsResult': 'The A record still points to the old IP, not web-01',
        'certs': [('example.com', 'expires in 23 days', WARN), ('api.example.com', 'expired', DANGER)],
        'certResult': '1 certificate expires in 23 days — renew early',
        'checks': ['Check environment', 'Install Node.js', 'Start the service', 'Verify port 3000'],
        'deployResult': 'HTTP/1.1 200 OK · service is up',
        'close': 'Connect Tencent Cloud to run your first query.',
        'safety': 'Read-only queries run directly; write actions such as deploys are confirmed in chat.',
    },
}
# (start, end) per scene; the outro owns the remainder.
TIMELINE = [(1.6, 5.0), (5.0, 8.4), (8.4, 11.8), (11.8, 15.2), (15.2, 18.6), (18.6, 22.4)]
OUTRO = 22.4


def ease(t):
    return 1 - (1 - min(1, max(0, t))) ** 3


def render(lang, font_path, output):
    strings = COPY[lang]
    fonts = {}

    def font(size):
        if size not in fonts:
            fonts[size] = ImageFont.truetype(font_path, size)
        return fonts[size]

    background = Image.new('RGB', (WIDTH, HEIGHT), '#0c192d')
    grid = ImageDraw.Draw(background)
    for x in range(0, WIDTH, 32):
        grid.line((x, 0, x, HEIGHT), fill='#132640')
    for y in range(0, HEIGHT, 32):
        grid.line((0, y, WIDTH, y), fill='#132640')

    def frame(tick):
        time = tick / FPS
        image = background.copy()
        d = ImageDraw.Draw(image)

        def text(x, y, label, size, color=INK, anchor='lt'):
            d.text((x, y), label, fill=color, font=font(size), anchor=anchor)

        def box(x, y, w, h, fill=PANEL, border='#345478', radius=10):
            d.rounded_rectangle((x, y, x + w, y + h), radius=radius, fill=fill, outline=border)

        # chrome
        d.rounded_rectangle((40, 28, 71, 59), radius=6, fill='#174270', outline='#5894d2')
        d.line([(47, 50), (54, 40), (59, 45), (65, 34)], fill=BLUE, width=3, joint='curve')
        text(85, 37, 'TENCENT CLOUD  /  LIGHTHOUSE', 14, BLUE)
        text(919, 37, strings['sample'], 14, MUTED, 'rt')
        d.line((40, 478, 920, 478), fill='#345478')
        d.rectangle((40, 477, 40 + 880 * (time / SECONDS), 480), fill=BLUE)
        text(40, 500, 'DSH  /  LIGHTHOUSE EXPERT', 13, MUTED)
        text(920, 500, f'{int(time):02d} / {SECONDS}', 13, MUTED, 'rt')

        if time < TIMELINE[0][0] or time >= OUTRO:
            opening = time < TIMELINE[0][0]
            p = ease((time if opening else time - OUTRO) / .5)
            top = 150 + int((1 - p) * 17)
            d.rounded_rectangle((68, top - 43, 100, top - 11), radius=6, fill='#174270', outline='#5894d2')
            d.line([(75, top - 20), (82, top - 30), (87, top - 25), (94, top - 36)], fill=BLUE, width=3, joint='curve')
            text(68, top + 12, strings['title'], 49)
            text(69, top + 90, strings['tagline'] if opening else strings['close'], 24, MUTED)
            for i, name in enumerate(strings['capabilities']):
                x = 68 + 198 * i
                box(x, top + 158, 183, 44, '#19324f')
                text(x + 14, top + 171, f'0{i + 1}  {name}', 18, BLUE)
            text(68, top + 224, strings['safety'], 16, MUTED)
            return image

        index = next(i for i, (_, end) in enumerate(TIMELINE) if time < end)
        start, end = TIMELINE[index]
        local = time - start
        y = 84 + int((1 - ease(local / .3)) * 12)
        text(40, y, f'0{index + 1}  /  {strings["labels"][index]}', 24)
        box(40, y + 42, 880, 318, '#112238')
        box(62, y + 60, 836, 44, '#193c61', '#4076ab', 8)
        prompt = strings['prompts'][index]
        shown = min(len(prompt), int(len(prompt) * ease(local / .45)))
        text(82, y + 73, prompt[:shown] + ('|' if shown < len(prompt) else ''), 18)
        if local < .55:
            return image
        body = y + 118

        if index == 0:
            text(64, body - 2, strings['regions'][0], 14, BLUE)
            text(894, body - 2, strings['summary'], 14, MUTED, 'rt')
            rows = [('web-01', '192.0.2.10', 0, 0), ('worker-01', '192.0.2.11', 1, 1), ('cache-01', '192.0.2.12', 2, 0), ('sh-web-01', '192.0.2.30', 3, 0)]
            filtered = local >= 1.55
            for i, (name, ip, state, region) in enumerate(rows):
                if local < .6 + i * .14:
                    break
                dim = filtered and state != 1
                ry = body + 18 + 45 * i
                box(62, ry, 836, 38, '#101d2e' if dim else '#172b45', '#1e3149' if dim else '#2f4c6d', 6)
                d.ellipse((82, ry + 14, 91, ry + 23), fill=MUTED if dim else (GREEN if state != 1 else MUTED))
                text(106, ry + 9, name, 17, MUTED if dim else INK)
                text(420, ry + 11, ip, 14, '#5f7186' if dim else MUTED)
                text(560, ry + 11, strings['regions'][region], 13, '#5f7186' if dim else MUTED)
                text(874, ry + 11, strings['states'][state], 15, '#5f7186' if dim else (GREEN if state != 1 else MUTED), 'rt')
            box(64, body + 198, 96, 30, '#193c61', '#4076ab', 8)
            text(78, body + 205, strings['filter'], 15, BLUE)
        elif index == 1:
            text(64, body - 2, strings['metric'], 15, BLUE)
            text(300, body - 2, strings['metric2'], 15, MUTED)
            text(894, body - 2, f'{strings["peak"]}62%', 18, INK, 'rt')
            for gy in (body + 66, body + 118, body + 170):
                d.line((80, gy, 884, gy), fill='#284564')
            points = [(87 + i * 133, body + 170 - v * 1.55) for i, v in enumerate((18, 31, 24, 42, 62, 38, 26))]
            p = ease((local - .6) / 1.2) * (len(points) - 1)
            k = min(int(p), len(points) - 2)
            a, b = points[k], points[k + 1]
            tip = (a[0] + (b[0] - a[0]) * (p - k), a[1] + (b[1] - a[1]) * (p - k))
            line = points[:k + 1] + [tip]
            d.polygon([(line[0][0], body + 170), *line, (tip[0], body + 170)], fill='#193958')
            d.line(line, fill=BLUE, width=3, joint='curve')
            d.ellipse((tip[0] - 3, tip[1] - 3, tip[0] + 3, tip[1] + 3), fill=INK)
            text(83, body + 182, '00:00', 13, MUTED)
            text(881, body + 182, '24:00', 13, MUTED, 'rt')
            box(62, body + 206, 836, 26, '#172b45', '#2f4c6d', 6)
            d.rectangle((64, body + 208, 64 + int(832 * .62), body + 230), fill='#2b7a5a')
            text(82, body + 210, strings['traffic'], 13, INK)
        elif index == 2:
            box(62, body, 836, 168, '#0a1626', '#2f4c6d', 6)
            lines = [0, 1, 2, 3, 4, 5]
            for i in lines:
                if local < .55 + i * .22:
                    break
                x = 82 if i in (0, 4) else 104
                color = BLUE if i in (0, 4) else DANGER if i == 2 else GREEN if i in (3, 5) else INK
                text(x, body + 12 + i * 26, strings['terminal'][i], 15, color)
            if local >= 1.9:
                box(62, body + 184, 836, 44, '#2a2434', '#5c4a6e', 6)
                text(82, body + 196, '⚠  ' + strings['diagnosis'], 17, WARN)
        elif index == 3:
            text(64, body - 2, 'example.com', 15, BLUE)
            text(894, body - 2, strings['expected'], 14, WARN, 'rt')
            for i, (host, kind, value) in enumerate(strings['records']):
                if local < .6 + i * .3:
                    break
                ry = body + 20 + 52 * i
                hot = i == 0
                box(62, ry, 836, 44, '#2a2434' if hot else '#172b45', '#5c4a6e' if hot else '#2f4c6d', 6)
                text(82, ry + 11, host, 17)
                text(230, ry + 13, kind, 14, MUTED)
                text(400, ry + 12, value, 16, WARN if hot else INK)
            if local >= 1.35:
                box(62, body + 184, 836, 44, '#2a2434', '#5c4a6e', 6)
                text(82, body + 196, '⚠  ' + strings['dnsResult'], 17, WARN)
        elif index == 4:
            for i, (name, state, color) in enumerate(strings['certs']):
                if local < .6 + i * .3:
                    break
                ry = body + 14 + 58 * i
                box(62, ry, 836, 50, '#172b45', '#2f4c6d', 6)
                text(82, ry + 14, name, 17)
                text(874, ry + 14, state, 15, color, 'rt')
                d.ellipse((612, ry + 19, 622, ry + 29), fill=color)
            if local >= 1.3:
                box(62, body + 140, 836, 44, '#2a2434', '#5c4a6e', 6)
                text(82, body + 152, '⚠  ' + strings['certResult'], 17, WARN)
        else:
            for i, name in enumerate(strings['checks']):
                if local < .45 + i * .34:
                    break
                ry = body + 4 + 40 * i
                done = local >= .45 + i * .34 + .18
                d.ellipse((64, ry + 8, 82, ry + 26), outline=GREEN, width=2, fill='#1d5c46' if done else None)
                if done:
                    d.line([(68, ry + 17), (73, ry + 22), (79, ry + 11)], fill=GREEN, width=2, joint='curve')
                text(96, ry + 7, name, 17, INK if done else MUTED)
            if local >= 1.95:
                box(62, body + 176, 836, 40, '#173a2e', '#3f7a61', 6)
                text(82, body + 187, '✓  ' + strings['deployResult'], 17, GREEN)
        return image

    frames = [frame(i) for i in range(FPS * SECONDS)]
    target = output / f'intro.{lang}.webp'
    frames[0].save(target, save_all=True, append_images=frames[1:],
                   duration=round(1000 / FPS), loop=0, quality=75, method=3)
    if target.stat().st_size > 5 * 1024 * 1024:
        raise ValueError(f'{target} exceeds the 5 MiB media budget')
    print(f'{target}: {target.stat().st_size:,} bytes, {len(frames)} frames')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--font', required=True, help='Path to a TrueType/OpenType font with Simplified Chinese support')
    args = parser.parse_args()
    output = Path(__file__).resolve().parents[1] / 'client' / 'media'
    output.mkdir(parents=True, exist_ok=True)
    for lang in COPY:
        render(lang, args.font, output)


if __name__ == '__main__':
    main()
