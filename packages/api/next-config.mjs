import { execFileSync } from 'node:child_process'

// Only public version identifiers are embedded. Authentication and storage settings stay at runtime.
function revision() {
  if (process.env.BUILD_SHA) {
    if (!/^[a-f0-9]{7,40}(-dirty)?$/i.test(process.env.BUILD_SHA)) throw Error('Invalid build revision')
    return process.env.BUILD_SHA
  }
  const git = (...args) => execFileSync('git',args,{encoding:'utf8',stdio:['ignore','pipe','ignore']}).trim()
  try {
    return git('rev-parse','--short','HEAD') + (git('status','--porcelain') ? '-dirty' : '')
  } catch { return 'unknown' }
}
const time = new Date(process.env.BUILD_TIMESTAMP || Date.now()).toISOString()
const digits = time.slice(0,19).replace(/\D/g,'')
export default {
  poweredByHeader: false,
  transpilePackages: ['@wrightery/api'],
  env: { API_BUILD_VERSION: '1.' + digits.slice(2,6) + '.' + digits.slice(6), API_BUILD_SHA: revision(), API_BUILT_AT: time },
}
