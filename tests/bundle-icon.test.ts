import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readBundleIcon } from '../src/main/inventory/bundle-icon';

const { readIconResource, nativeImage, image } = vi.hoisted(() => {
  const image = {
    isEmpty: vi.fn(),
    getSize: vi.fn(),
    resize: vi.fn(),
    toDataURL: vi.fn(),
  };
  return {
    readIconResource: vi.fn(),
    nativeImage: { createFromBuffer: vi.fn() },
    image,
  };
});
vi.mock('../src/main/inventory/icon-resource', () => ({ readIconResource }));
vi.mock('electron', () => ({ nativeImage }));

describe('normalized plugin artwork', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    readIconResource.mockResolvedValue(Buffer.from('png'));
    nativeImage.createFromBuffer.mockReturnValue(image);
    image.isEmpty.mockReturnValue(false);
    image.getSize.mockReturnValue({ width: 256, height: 128 });
    image.resize.mockReturnValue(image);
    image.toDataURL.mockReturnValue('data:image/png;base64,dGVzdA==');
  });

  it('normalizes image size while preserving aspect ratio', async () => {
    expect(await readBundleIcon('/bundle', 'Icon.icns')).toBe(
      'data:image/png;base64,dGVzdA==',
    );
    expect(image.resize).toHaveBeenCalledWith({ width: 64 });
    image.getSize.mockReturnValue({ width: 128, height: 256 });
    await readBundleIcon('/bundle', 'Icon.icns');
    expect(image.resize).toHaveBeenLastCalledWith({ height: 64 });
  });

  it('does not decode absent artwork', async () => {
    readIconResource.mockResolvedValue(null);
    expect(await readBundleIcon('/bundle', null)).toBeNull();
    expect(nativeImage.createFromBuffer).not.toHaveBeenCalled();
  });

  it('falls back on decoding errors, empty images and excessive output', async () => {
    image.isEmpty.mockReturnValueOnce(true);
    expect(await readBundleIcon('/bundle', 'Icon.png')).toBeNull();
    image.toDataURL.mockReturnValueOnce('a'.repeat(64 * 1024 + 1));
    expect(await readBundleIcon('/bundle', 'Icon.png')).toBeNull();
    nativeImage.createFromBuffer.mockImplementationOnce(() => {
      throw new Error('Invalid PNG');
    });
    expect(await readBundleIcon('/bundle', 'Icon.png')).toBeNull();
  });
});
