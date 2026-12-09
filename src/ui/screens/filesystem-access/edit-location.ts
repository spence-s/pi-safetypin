import {readdir, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import {getSelectListTheme, type ExtensionCommandContext} from '@earendil-works/pi-coding-agent';
import {
  Container,
  Editor,
  SelectList,
  Text,
} from '@earendil-works/pi-tui';
import type {ConfigStore} from '../../../config/index.ts';
import {accessOptions, type Entry, type Permission} from '../../utilities.ts';

const globChars = /[*?\[\]\{\}]/v;

/**
 * Starts from the configured access and scope before collecting an edit without writing configuration.
 */
export async function editLocation(
  {cwd, ui}: ExtensionCommandContext,
  id: string,
  locations: Map<string, {entry: Entry; rules: Map<string, Permission[]>}>,
  scopes: Array<{source: string; label: string; store: ConfigStore}>,
) {
  const location = locations.get(id);

  let entry = location?.entry;

  if (entry === undefined) {
    const value = await ui.custom<string | undefined>((tui, theme, keybindings, done) => {
      const container = new Container();
      container.addChild(new Text(theme.fg('accent', 'Location (absolute or relative to this project)'), 0, 1));
      const editor = new Editor(tui, {borderColor: text => theme.fg('muted', text), selectList: getSelectListTheme()});
      editor.setAutocompleteProvider({
        /**
         * Treats the entire input as one literal path, including spaces and glob characters.
         */
        async getSuggestions(lines, cursorLine, cursorCol) {
          const prefix = (lines[cursorLine] ?? '').slice(0, cursorCol);
          if (prefix === '~') {
            return {prefix, items: [{value: `~${sep}`, label: `~${sep}`}]};
          }

          const expanded = prefix.startsWith(`~${sep}`) ? `${homedir()}${prefix.slice(1)}` : prefix;
          const directoryEnd = prefix.lastIndexOf(sep) + 1;
          const directoryPrefix = prefix.slice(0, directoryEnd);
          const namePrefix = prefix.slice(directoryEnd);
          const directory = resolve(cwd, prefix.endsWith(sep) ? expanded : dirname(expanded));
          try {
            const entries = await readdir(directory, {withFileTypes: true});
            const items = await Promise.all(entries.filter(candidate => !/\p{Control}/v.test(candidate.name) && candidate.name.startsWith(namePrefix)).map(async candidate => {
              const isDirectory = candidate.isDirectory() || (candidate.isSymbolicLink() && await stat(join(directory, candidate.name)).then(info => info.isDirectory()).catch(() => false));
              const name = `${candidate.name}${isDirectory ? sep : ''}`;
              return {value: `${directoryPrefix}${name}`, label: name};
            }));
            items.sort((a, b) => a.label.localeCompare(b.label));
            return {prefix, items};
          } catch {
            // Missing or unreadable directories must not prevent entering a new path.
            return null;
          }
        },
        /**
         * Inserts literal paths without shell quoting or attachment/command semantics.
         */
        applyCompletion(lines, cursorLine, cursorCol, item) {
          const nextLines = [...lines];
          nextLines[cursorLine] = item.value + (lines[cursorLine] ?? '').slice(cursorCol);
          return {lines: nextLines, cursorLine, cursorCol: item.value.length};
        },
      });
      editor.onSubmit = done;
      container.addChild(editor);
      container.addChild(new Text(theme.fg('dim', 'Tab: complete path · Enter: submit · Esc: cancel'), 0, 1));
      return {
        /**
         * Exposes the editor's focus to Pi's custom component host.
         */
        get focused() {
          return editor.focused;
        },
        /**
         * Keeps IME cursor placement attached to the path editor.
         */
        set focused(isFocused: boolean) {
          editor.focused = isFocused;
        },
        /**
         * Keeps layout delegated to the standard container.
         */
        render(width: number) {
          return container.render(width);
        },
        /**
         * Refreshes child components when the terminal changes.
         */
        invalidate() {
          container.invalidate();
        },
        /**
         * Lets Escape dismiss suggestions before cancelling the path prompt.
         */
        handleInput(data: string) {
          if (keybindings.matches(data, 'tui.select.cancel') && !editor.capturesViewportInput) {
            done(undefined);
            return;
          }

          editor.handleInput(data);
          tui.requestRender();
        },
      };
    });
    if (value === undefined) {
      return;
    }

    const input = value.trim();
    if (input === '' || /\p{Control}/v.test(input)) {
      ui.notify('Enter a valid file or folder path.', 'warning');
      return;
    }

    const path = resolve(
      cwd,
      input === '~' || input.startsWith('~/') || (sep === '\\' && input.startsWith('~\\'))
        ? `${homedir()}${input.slice(1)}`
        : input,
    );

    entry = globChars.test(path) ? {path, literal: true} : path;
  }

  if (typeof entry !== 'string' && (entry.path === undefined || entry.literal !== true)) {
    throw new Error('Invalid filesystem path entry.');
  }

  const entryId = JSON.stringify(entry);
  const existingRules = locations.get(entryId)?.rules;
  const storedPath = typeof entry === 'string' ? entry : entry.path ?? '';
  let displayPath = storedPath;
  if (storedPath === homedir()) {
    displayPath = '~';
  } else if (existingRules?.has('Local') && !existingRules.has('Global') && isAbsolute(storedPath)) {
    displayPath = relative(cwd, storedPath);
    if (displayPath === '') {
      displayPath = '.';
    }
  } else if (storedPath.startsWith(`${homedir()}${sep}`)) {
    displayPath = `~${storedPath.slice(homedir().length)}`;
  }

  const pathLabel = (typeof entry === 'string' ? displayPath : `${displayPath} (literal)`).replaceAll(/\p{Control}/gv, '�');
  const options = (existingRules?.size ?? 0) > 0 ? accessOptions : accessOptions.slice(0, -1);
  const currentSource = existingRules?.has('Local') ? 'Local' : 'Global';
  const currentRules = existingRules?.get(currentSource);
  const selectedIndex = options.findIndex(option => option.rules.length === currentRules?.length
    && option.rules.every(rule => currentRules.includes(rule)));
  const access = await ui.custom<string | undefined>((tui, theme, _keybindings, done) => {
    const container = new Container();
    const title = theme.fg('accent', theme.bold(`Access for ${pathLabel}`));
    container.addChild(new Text(title, 0, 1));
    const list = new SelectList(options.map(option => ({value: option.label, label: option.label})), options.length, getSelectListTheme());
    list.setSelectedIndex(Math.max(0, selectedIndex));
    list.onSelect = item => {
      done(item.value);
    };

    list.onCancel = () => {
      done(undefined);
    };

    container.addChild(list);
    return Object.assign(container, {
      /**
       * Keeps keyboard navigation on the access list beneath the title.
       */
      handleInput(data: string) {
        list.handleInput(data);
        tui.requestRender();
      },
    });
  });
  const option = options.find(option => option.label === access);

  if (option === undefined) {
    return;
  }

  let destinations = scopes.filter(({source}) => existingRules?.has(source));
  if (option.rules.length > 0) {
    const scope = await ui.custom<string | undefined>((tui, theme, _keybindings, done) => {
      const container = new Container();
      const title = theme.fg('accent', theme.bold(`Save “${option.label}” for ${pathLabel} to`));
      container.addChild(new Text(title, 0, 1));
      const list = new SelectList(scopes.map(({label}) => ({value: label, label})), scopes.length, getSelectListTheme());
      list.setSelectedIndex(Math.max(0, scopes.findIndex(({source}) => source === currentSource)));
      list.onSelect = item => {
        done(item.value);
      };

      list.onCancel = () => {
        done(undefined);
      };

      container.addChild(list);
      return Object.assign(container, {
        /**
         * Keeps keyboard navigation on the scope list beneath the title.
         */
        handleInput(data: string) {
          list.handleInput(data);
          tui.requestRender();
        },
      });
    });
    const destination = scopes.find(({label}) => label === scope);
    if (destination === undefined) {
      return;
    }

    destinations = [destination];
  }

  return {
    entry, entryId, option, destinations,
  };
}
