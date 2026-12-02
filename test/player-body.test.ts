import { describe, it, expect } from 'vitest';
import { playerBody, subtitleContentType, subtitleExtension } from '../src/shift/player-body.js';

const ass = `[Script Info]\r\nScriptType: v4.00+\r\n\r\n[V4+ Styles]\r\nFormat: Name, Fontname, Fontsize\r\nStyle: Default,Arial,20\r\n\r\n[Events]\r\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\r\nDialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\i1}مرحبا{\\i0}\\Nكيف حالك\r\nDialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,Hello\r\n`;

describe('playerBody', () => {
  it('keeps ASS/SSA styled unless the install converts it', () => {
    expect(playerBody(ass)).toMatch(/\[Script Info\]|Dialogue:/);
    expect(subtitleContentType(playerBody(ass))).toBe('text/x-ssa');
  });
  it('sends ASS/SSA as SRT when the install converts it', () => {
    const out = playerBody(ass, true);
    expect(subtitleContentType(out)).toBe('application/x-subrip');
    expect(out).not.toMatch(/\[Script Info\]|Dialogue:/);
    expect(out).toMatch(/00:00:01,000 --> 00:00:02,500/);
    expect(out).toMatch(/مرحبا/);
    expect(out).toMatch(/Hello/);
  });
  it('leaves SRT as it is (apart from the right-to-left marks)', () => {
    const srt = '1\n00:00:01,000 --> 00:00:02,000\nHello\n';
    expect(playerBody(srt)).toBe(srt);
  });
  it('labels WebVTT as text/vtt and keeps it VTT', () => {
    const vtt = '\uFEFFWEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n';
    expect(playerBody(vtt)).toBe(vtt);
    expect(subtitleContentType(playerBody(vtt))).toBe('text/vtt');
    expect(subtitleExtension(vtt)).toBe('vtt');
    expect(subtitleContentType('WEBVTT - title\n\n00:01.000 --> 00:02.000\nHi\n')).toBe('text/vtt');
    expect(subtitleContentType('1\n00:00:01,000 --> 00:00:02,000\nWEBVTT\n')).toBe('application/x-subrip');
    expect(subtitleExtension(ass)).toBe('ass');
  });
  it('sends a file it cannot convert unchanged', () => {
    const broken = '[Script Info]\nScriptType: v4.00+\n[Events]\nFormat: Text, Start\nDialogue: x,y\n';
    expect(playerBody(broken)).toBe(broken);
  });
});
