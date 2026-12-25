export function samplePDF() {
  const line = "BT /F1 12 Tf 40 750 Td (Kite PDF fixture TypeScript) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${line.length} >>\nstream\n${line}\nendstream`,
  ];
  let text = "%PDF-1.4\n";
  const xref = ["0000000000 65535 f "];
  objects.forEach((body, i) => {
    xref.push(String(text.length).padStart(10, "0") + " 00000 n ");
    text += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  return Buffer.from(text + `xref\n0 6\n${xref.join("\n")}\ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${text.length}\n%%EOF\n`);
}
