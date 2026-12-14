import { describe, expect, it } from 'vitest'
import { sanitizeSvg } from '../src/markdown/svg.js'
import { isPrivateIp } from '../src/renderer/network.js'

describe('SSRF IP guard', () => {
  it('blocks loopback, RFC1918, cloud metadata, CGNAT, and private IPv6 addresses', () => {
    const blocked = [
      '127.0.0.1',
      '127.255.255.254',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.1.1',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fd12:3456::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
      'not-an-ip',
    ]

    for (const ip of blocked) {
      expect(isPrivateIp(ip), `expected ${ip} to be blocked`).toBe(true)
    }
  })

  it('allows public IPv4 and IPv6 addresses', () => {
    const allowed = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111']
    for (const ip of allowed) {
      expect(isPrivateIp(ip), `expected ${ip} to be allowed`).toBe(false)
    }
  })
})

describe('SVG sanitizer', () => {
  it('strips scripts, event handlers, foreignObject, SMIL animations, and unsafe URLs', () => {
    const hostile = [
      '<svg viewBox="0 0 200 100" onload="alert(1)">',
      '  <style>@import url("http://169.254.169.254/a.css"); .a { background: url(https://evil.test/x.png); fill: #2563eb; }</style>',
      '  <script>fetch("http://169.254.169.254/latest/meta-data/")</script>',
      '  <foreignObject width="100" height="100"><iframe src="http://127.0.0.1:9090/healthz"></iframe></foreignObject>',
      '  <a href="javascript:alert(1)"><rect class="a" width="100" height="50" onclick="evil()" style="background:url(http://evil.test/s.png);opacity:0.9"/></a>',
      '  <image href="http://169.254.169.254/secret.png" width="20" height="20"/>',
      '  <use xlink:href="https://evil.test/sprite.svg#x"/>',
      '  <animate attributeName="href" to="javascript:alert(2)"/>',
      '</svg>',
    ].join('\n')

    const clean = sanitizeSvg(hostile, { idPrefix: 'zf-svg-0-' })
    expect(clean).not.toBeNull()
    expect(clean).not.toContain('<script')
    expect(clean).not.toContain('foreignObject')
    expect(clean).not.toContain('<iframe')
    expect(clean).not.toContain('onload')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('169.254.169.254')
    expect(clean).not.toContain('evil.test')
    expect(clean).not.toContain('@import')
    expect(clean).not.toContain('<animate')
    expect(clean).toContain('fill: #2563eb')
    expect(clean).toContain('opacity:0.9')
  })

  it('rejects unclosed or non-SVG root markup', () => {
    expect(sanitizeSvg('<div><svg></svg></div>', { idPrefix: 'zf-svg-0-' })).toBeNull()
    expect(sanitizeSvg('<svg><rect width="10" height="10">', { idPrefix: 'zf-svg-0-' })).toBeNull()
  })
})
