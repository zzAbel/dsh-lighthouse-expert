import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = join(dirname(require.resolve('tencentcloud-sdk-nodejs/package.json')), 'tencentcloud/services')
const output = new URL('../lib/api-index/', import.meta.url)
mkdirSync(output, { recursive: true })
const catalog = []
const doc = node => (node.jsDoc ?? []).map(d => ts.getTextOfJSDocComment(d.comment) ?? '').join('\n')
for (const service of readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()) {
  const versions = {}
  for (const versionDir of readdirSync(join(root, service)).filter(n => /^v\d{8}$/.test(n)).sort()) {
    const dir = join(root, service, versionDir)
    const models = ts.createSourceFile('models.d.ts', readFileSync(join(dir, `${service}_models.d.ts`), 'utf8'), ts.ScriptTarget.Latest, true)
    const client = ts.createSourceFile('client.d.ts', readFileSync(join(dir, `${service}_client.d.ts`), 'utf8'), ts.ScriptTarget.Latest, true)
    const definitions = new Map(models.statements.filter(ts.isInterfaceDeclaration).map(n => [n.name.text, n]))
    function schema(type, stack = []) {
      if (!type) return {}
      if (ts.isParenthesizedTypeNode(type)) return schema(type.type, stack)
      if (ts.isArrayTypeNode(type)) return { type: 'array', items: schema(type.elementType, stack) }
      if (ts.isUnionTypeNode(type)) return { anyOf: type.types.map(t => schema(t, stack)) }
      if (ts.isLiteralTypeNode(type)) {
        if (type.literal.kind === ts.SyntaxKind.NullKeyword) return { type: 'null' }
        if (ts.isStringLiteral(type.literal)) return { const: type.literal.text, type: 'string' }
        if (ts.isNumericLiteral(type.literal)) return { const: Number(type.literal.text), type: 'number' }
        return {}
      }
      const primitives = { [ts.SyntaxKind.StringKeyword]: 'string', [ts.SyntaxKind.NumberKeyword]: 'number', [ts.SyntaxKind.BooleanKeyword]: 'boolean', [ts.SyntaxKind.ObjectKeyword]: 'object' }
      if (primitives[type.kind]) return { type: primitives[type.kind] }
      if (ts.isTypeReferenceNode(type)) {
        const name = type.typeName.getText()
        if (name === 'Array') return { type: 'array', items: schema(type.typeArguments?.[0], stack) }
        const def = definitions.get(name)
        if (!def || stack.includes(name)) return {}
        const properties = {}, required = []
        for (const field of def.members.filter(ts.isPropertySignature)) {
          const key = field.name.getText().replace(/^["']|["']$/g, '')
          properties[key] = { ...schema(field.type, [...stack, name]), description: doc(field) }
          if (!field.questionToken) required.push(key)
        }
        return { type: 'object', properties, required, additionalProperties: false }
      }
      return {}
    }
    const version = `${versionDir.slice(1, 5)}-${versionDir.slice(5, 7)}-${versionDir.slice(7, 9)}`
    const actions = {}
    for (const cls of client.statements.filter(ts.isClassDeclaration)) {
      for (const method of cls.members.filter(ts.isMethodDeclaration)) {
        const action = method.name.getText()
        if (!/^[A-Z][A-Za-z0-9]+$/.test(action)) continue
        const inputSchema = schema(method.parameters[0]?.type)
        // Null request types represent no-parameter APIs; request params are always objects on the wire.
        actions[action] = { description: doc(method), inputSchema: inputSchema.type === 'object' ? inputSchema : { type: 'object', properties: {}, required: [], additionalProperties: false } }
        catalog.push({ service, version, action, description: doc(method).slice(0, 500) })
      }
    }
    versions[version] = actions
  }
  writeFileSync(new URL(`${service}.json`, output), JSON.stringify(versions))
}
writeFileSync(new URL('catalog.json', output), JSON.stringify({ sdkVersion: require('tencentcloud-sdk-nodejs/package.json').version, actions: catalog }))
console.log(`API index: ${new Set(catalog.map(c => c.service)).size} services, ${catalog.length} versioned actions`)
