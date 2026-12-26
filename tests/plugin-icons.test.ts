import { describe, expect, it } from 'vitest';
import type { PluginFormat } from '../src/shared/plugin';
import {
  formatIcon,
  pluginIcon,
  rejectPluginArtwork,
} from '../src/renderer/plugin-icons';

describe('format and plugin icons', () => {
  it('uses distinct original shapes for the five supported formats', () => {
    const formats: PluginFormat[] = ['AU', 'VST2', 'VST3', 'AAX', 'CLAP'];
    const shapes = formats.map((format) =>
      formatIcon(format).replace(/data-plugin-format="[^"]*"/, ''),
    );
    expect(new Set(shapes).size).toBe(5);
    for (const format of formats)
      expect(formatIcon(format)).toContain(`data-plugin-format="${format}"`);
  });

  it('has a safe fallback even for an unexpected format value', () => {
    expect(formatIcon('Unknown')).toContain('data-plugin-format="Unknown"');
    expect(formatIcon('"><script>' as PluginFormat)).not.toContain('<script>');
  });

  it('prefers normalized PNG artwork while retaining the format fallback', () => {
    const html = pluginIcon({
      format: 'AU',
      iconDataUrl: 'data:image/png;base64,AAAA',
    });
    expect(html).toContain('has-artwork');
    expect(html).toContain('<img');
    expect(html).toContain('data-plugin-format="AU"');
  });

  it('never renders remote images, paths, SVG data or untrusted markup', () => {
    for (const iconDataUrl of [
      null,
      undefined,
      'https://example.com/image.png',
      'file:///image.png',
      'data:image/svg+xml;base64,AAAA',
      'data:image/png;base64," onerror="alert(1)',
      'data:image/png;base64,' + 'A'.repeat(64 * 1024),
    ]) {
      expect(pluginIcon({ format: 'VST3', iconDataUrl })).not.toContain('<img');
      expect(pluginIcon({ format: 'VST3', iconDataUrl })).toContain(
        'data-plugin-format="VST3"',
      );
    }
  });

  it('keeps failed images on the format fallback across rerenders', () => {
    const iconDataUrl = 'data:image/png;base64,YmFk';
    rejectPluginArtwork(iconDataUrl);
    expect(pluginIcon({ format: 'CLAP', iconDataUrl })).not.toContain('<img');
  });
});
