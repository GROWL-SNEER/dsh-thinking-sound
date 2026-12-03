/** Parse the locale bundles and report what they advertise. */
const { readFileSync } = require('node:fs')

let failures = 0
for (const file of process.argv.slice(2)) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    const title = parsed && parsed.meta ? parsed.meta.title : ''
    const description = parsed && parsed.meta ? parsed.meta.description : ''
    if (typeof title !== 'string' || title === '' || typeof description !== 'string' || description === '') {
      failures += 1
      console.log(`BAD  ${file}: meta.title / meta.description missing`)
      continue
    }
    console.log(`OK   ${file}: ${title} (${description.length} chars)`)
  } catch (error) {
    failures += 1
    console.log(`FAIL ${file}: ${error.message}`)
  }
}
console.log(failures === 0 ? 'HEADLESS {"failures":0}' : `HEADLESS {"failures":${failures}}`)
