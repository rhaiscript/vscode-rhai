import * as vscode from "vscode"
import {Uri} from "vscode"
import {RhaiError, squigglyLineErrors} from "./errors"
import * as rhai from '../dist/rhai/rhai_wasm.js'

export function isRhaiDocument(document: vscode.TextDocument) {
    return document.languageId === 'rhai' && document.uri.path.endsWith('.rhai')
}

export async function compileRhaiHandler(diagnostics: vscode.DiagnosticCollection, carets: {
    type: vscode.TextEditorDecorationType,
    byUri: Map<string, vscode.Range[]>
}, uri?: vscode.Uri) {
    const document = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document
    if (!document) {
        return
    }
    if (!isRhaiDocument(document)) {
        await vscode.window.showWarningMessage('Rhai: open a .rhai file to check its syntax')
        return
    }
    const errors = rhai.compile(document.getText()) as RhaiError[]
    diagnostics.delete(document.uri)
    await squigglyLineErrors(errors, document, diagnostics, carets)
}

export async function compileAllGrainHandler(diagnostics: vscode.DiagnosticCollection, carets: {
    type: vscode.TextEditorDecorationType,
    byUri: Map<string, vscode.Range[]>
}, projectDirectoryUri?: vscode.Uri) {
    const projectDirectories = projectDirectoryUri
        ? [projectDirectoryUri]
        : vscode.workspace.workspaceFolders?.map(folder => folder.uri) ?? []

    const rhaiFiles = []
    for (const projectDirectory of projectDirectories) {
        rhaiFiles.push(...(await findRhaiFilesUriInProject(projectDirectory)))
    }
    console.log(`Found ${rhaiFiles.length} Rhai files: ${rhaiFiles.map(uri => uri.toString()).join(', ')}`)
    for (const uri of rhaiFiles) {
        await compileGrainHandler(diagnostics, carets, uri)
    }
}


export async function compileGrainHandler(diagnostics: vscode.DiagnosticCollection, carets: {
    type: vscode.TextEditorDecorationType,
    byUri: Map<string, vscode.Range[]>
}, uri?: vscode.Uri) {
    const document = uri ? await vscode.workspace.openTextDocument(uri) : vscode.window.activeTextEditor?.document
    if (!document) {
        return
    }
    try {
        if (!isRhaiDocument(document)) {
            await vscode.window.showWarningMessage('Rhai: open a .rhai file to compile it to Grain')
            return
        }
        const bytes = rhai.compile_grain(document.getText())
        diagnostics.delete(document.uri)
        clearCarets(carets, document.uri.toString())
        await vscode.workspace.fs.writeFile(document.uri.with({path: document.uri.path.replace(/\.rhai$/, '.rgrn')}), bytes)
    } catch (error) {
        const errors = Array.isArray(error) ? error : [error]
        await squigglyLineErrors(errors as RhaiError[], document, diagnostics, carets)
    }
}


async function findRhaiFilesUriInProject(projectDirectoryUri: Uri): Promise<Uri[]> {
    const entries = await vscode.workspace.fs.readDirectory(projectDirectoryUri)
    const rhaiFiles = []
    for (const [name, type] of entries) {
        const uri =vscode.Uri.joinPath(projectDirectoryUri, name)
        if (type === vscode.FileType.File && name.endsWith('.rhai')) {
            rhaiFiles.push(uri)
        }
        if (type === vscode.FileType.Directory) {
            rhaiFiles.push(...await findRhaiFilesUriInProject(uri))
        }
    }
    return rhaiFiles
}

function clearCarets(carets: {
    type: vscode.TextEditorDecorationType,
    byUri: Map<string, vscode.Range[]>
}, url: string) {
    const ranges = carets.byUri.get(url)
    if (ranges) {
        const editors = vscode.window.visibleTextEditors.filter(e => e.document.uri.toString() === url)
        for (const e of editors) {
            e.setDecorations(carets.type, [])
        }
        carets.byUri.delete(url)
    }
}



