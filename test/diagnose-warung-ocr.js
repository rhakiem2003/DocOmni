const fs = require('node:fs');
const path = require('node:path');
const { recognizeImage } = require('../ocr-engine');

(async () => {
  const image = fs.readFileSync(path.join(__dirname, 'fixtures', 'warung-pasta.jpg'));
  const result = await recognizeImage(image, { speedMode: false, usePaddleFallback: true });
  const report = {
    confidence: result.confidence,
    preprocessing: result.preprocessing,
    text: result.text,
    rawText: result.rawText,
    paddleText: result.paddleText,
    warnings: result.warnings
  };
  fs.writeFileSync(path.join(__dirname, 'artifacts', 'warung-pasta-deep-diagnostic.json'), JSON.stringify(report, null, 2));
  process.stdout.write(JSON.stringify({
    confidence: report.confidence,
    engine: report.preprocessing.engineUsed,
    selectedVariant: report.preprocessing.selectedVariant,
    candidateDiagnostics: report.preprocessing.candidateDiagnostics,
    text: report.text,
    paddleText: report.paddleText,
    warnings: report.warnings
  }, null, 2) + '\\n');
})().catch(error => { console.error(error); process.exitCode = 1; });
