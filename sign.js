// Apple Silicon refuses apps without a valid signature; ad-hoc sign since there is no Apple certificate.
const { execFileSync } = require('node:child_process');
const path = require('node:path');
module.exports = ({ electronPlatformName, appOutDir, packager }) => {
  if (electronPlatformName !== 'darwin') return;
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', path.join(appOutDir, `${packager.appInfo.productFilename}.app`)]);
};
