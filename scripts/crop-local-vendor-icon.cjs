// Maintenance worker run by Electron, never by a plugin or the renderer.
const { app, nativeImage } = require('electron');
const fs = require('node:fs/promises');
const path = require('node:path');

app.enableSandbox();
const [input, output] = process.argv.slice(2);
app.setPath('userData', path.join(path.dirname(input), 'electron-profile'));
app.whenReady().then(async () => {
  try {
    const image = nativeImage.createFromBuffer(await fs.readFile(input));
    const size = image.getSize();
    if (image.isEmpty() || size.width !== 354 || size.height !== 68)
      throw new Error('Reviewed sprite dimensions changed');
    const cropped = image
      .crop({ x: 0, y: 34, width: 354, height: 34 })
      .resize({ width: 128 });
    if (cropped.getSize().height > 13)
      throw new Error('Unexpected crop dimensions');
    await fs.writeFile(output, cropped.toPNG());
    app.exit(0);
  } catch (error) {
    console.error(error.message);
    app.exit(1);
  }
});
