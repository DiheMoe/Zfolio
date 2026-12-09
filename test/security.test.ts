import { describe, expect, it } from 'vitest'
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
