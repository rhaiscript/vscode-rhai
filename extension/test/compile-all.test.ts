import * as assert from 'assert'
import * as sinon from 'sinon'
import * as vscode from 'vscode'
import * as h from './helpers'

const COMMAND = 'rhai.compileAllGrain'
const VALID = 'let x = 1 + 2;\nprint(x);\n'
const INVALID = 'let x = ;\n'

async function assertCompiled(source: vscode.Uri): Promise<void> {
    const output = h.grainUri(source)
    const bytes = await vscode.workspace.fs.readFile(output)
    assert.strictEqual(Buffer.from(bytes).toString('ascii', 0, 4), 'RGRN', output.path)
    assert.deepStrictEqual(vscode.languages.getDiagnostics(source), [])
}

suite('Compile all Rhai files to Grain', () => {
    let sandbox: sinon.SinonSandbox
    let folder: string
    let directory: vscode.Uri

    suiteSetup(async () => {
        await h.activateExtension()
    })

    setup(async () => {
        await h.restoreSettings()
        await h.updateSetting('rhai', 'compileGrainOnSave', 'off', vscode.ConfigurationTarget.Workspace)
        sandbox = sinon.createSandbox()
        h.stubInformationMessage(sandbox, undefined)
        folder = h.freshName('compile-all', '')
        directory = h.workspaceUri(folder)
        await vscode.workspace.fs.createDirectory(directory)
    })

    teardown(async () => {
        sandbox.restore()
        await h.closeAllEditors()
        await h.deleteCreatedFiles()
        await vscode.workspace.fs.delete(directory, {recursive: true})
        await h.restoreSettings()
    })

    test('without an argument compiles the workspace root and nested files without an active editor', async () => {
        await h.closeAllEditors()
        const root = await h.createFile(h.freshName('root'), VALID)
        const nested = await h.createFile(`${folder}/nested.rhai`, VALID)

        await vscode.commands.executeCommand(COMMAND)

        await assertCompiled(root)
        await assertCompiled(nested)
    })

    test('a directory argument includes descendants but excludes parent and sibling files', async () => {
        const selected = vscode.Uri.joinPath(directory, 'my scripts')
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(selected, 'modules'))
        await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(directory, 'other'))
        const direct = await h.createFile(`${folder}/my scripts/main.rhai`, VALID)
        const nested = await h.createFile(`${folder}/my scripts/modules/math.rhai`, VALID)
        const parent = await h.createFile(`${folder}/main.rhai`, VALID)
        const sibling = await h.createFile(`${folder}/other/math.rhai`, VALID)

        await vscode.commands.executeCommand(COMMAND, selected)

        await assertCompiled(direct)
        await assertCompiled(nested)
        assert.strictEqual(await h.exists(h.grainUri(parent)), false)
        assert.strictEqual(await h.exists(h.grainUri(sibling)), false)
    })

    test('visits every sibling directory and keeps same-named outputs beside their sources', async () => {
        const sources: vscode.Uri[] = []
        for (const child of ['first', 'second', 'third']) {
            await vscode.workspace.fs.createDirectory(vscode.Uri.joinPath(directory, child))
            sources.push(await h.createFile(`${folder}/${child}/init.rhai`, VALID))
        }

        await vscode.commands.executeCommand(COMMAND, directory)

        for (const source of sources) {
            await assertCompiled(source)
        }
    })

    test('recompiling a directory overwrites each existing .rgrn with its own updated bytecode', async () => {
        const firstName = `${folder}/first.rhai`
        const secondName = `${folder}/second.rhai`
        const first = await h.createFile(firstName, 'print(10);')
        const second = await h.createFile(secondName, 'print(20);')
        await vscode.commands.executeCommand(COMMAND, directory)
        const firstHash = await h.grainHash(first)
        const secondHash = await h.grainHash(second)
        assert.notStrictEqual(firstHash, secondHash)

        // Swap the scripts. With compile-on-save off, only the next batch should swap the hashes.
        await h.saveRhai(firstName, 'print(20);')
        await h.saveRhai(secondName, 'print(10);')
        assert.strictEqual(await h.grainHash(first), firstHash)
        assert.strictEqual(await h.grainHash(second), secondHash)

        await vscode.commands.executeCommand(COMMAND, directory)
        assert.strictEqual(await h.grainHash(first), secondHash, firstName)
        assert.strictEqual(await h.grainHash(second), firstHash, secondName)
    })

    test('ignores non-Rhai files and unrelated bytecode', async () => {
        const warning = h.stubWarningMessage(sandbox)
        await h.createFile(`${folder}/notes.txt`, VALID)
        const existing = await h.createFile(`${folder}/previous.rgrn`, 'unchanged')

        await vscode.commands.executeCommand(COMMAND, directory)

        sinon.assert.notCalled(warning)
        assert.strictEqual(await h.exists(vscode.Uri.joinPath(directory, 'notes.rgrn')), false)
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(existing)).toString(), 'unchanged')
    })

    test('reports errors on each invalid source and still compiles valid files', async () => {
        const first = await h.createFile(`${folder}/broken.rhai`, INVALID)
        const valid = await h.createFile(`${folder}/main.rhai`, VALID)
        const second = await h.createFile(`${folder}/other.rhai`, INVALID)

        await vscode.commands.executeCommand(COMMAND, directory)

        await assertCompiled(valid)
        for (const source of [first, second]) {
            const diagnostics = vscode.languages.getDiagnostics(source)
            assert.strictEqual(diagnostics.length, 1, source.path)
            assert.strictEqual(diagnostics[0].severity, vscode.DiagnosticSeverity.Error)
            assert.strictEqual(await h.exists(h.grainUri(source)), false)
        }
    })

    test('recompiling uses unsaved fixes and clears stale diagnostics without saving', async () => {
        const name = `${folder}/fix.rhai`
        const source = await h.createFile(name, INVALID)
        await vscode.commands.executeCommand(COMMAND, directory)
        assert.ok(vscode.languages.getDiagnostics(source).length > 0)

        const {document} = await h.openRhai(name, VALID)
        await vscode.commands.executeCommand(COMMAND, directory)

        await assertCompiled(source)
        assert.ok(document.isDirty)
        assert.strictEqual(Buffer.from(await vscode.workspace.fs.readFile(source)).toString(), INVALID)
    })
})
