// Ported from plasma_lrc/src/parsers/tokenpunctuationhelper.h

export const StandaloneQuoteRole = Object.freeze({
  None: 0,
  Opening: 1,
  Closing: 2,
});

const LETTER_OR_NUMBER_RE = /[\p{L}\p{N}]/u;

function isLetterOrNumber(c) {
  return Boolean(c) && LETTER_OR_NUMBER_RE.test(c);
}

export function isCjkChar(c) {
  if (!c) return false;
  const u = c.charCodeAt(0);
  return (u >= 0x3040 && u <= 0x30FF)
    || (u >= 0x3400 && u <= 0x4DBF)
    || (u >= 0x4E00 && u <= 0x9FFF)
    || (u >= 0xF900 && u <= 0xFAFF);
}

export function isApostropheChar(c) {
  return c === '\'' || c === '\u2019' || c === '\u02BC' || c === '\uFF07';
}

function stripTrailingSentencePunct(str) {
  return str.replace(/[,.\!?;:]+$/, '');
}

export function isContractionSuffix(text) {
  let s = String(text || '').trim();
  if (!s) return false;
  if (isApostropheChar(s[0])) s = s.slice(1);
  s = stripTrailingSentencePunct(s).toLowerCase();
  return s === 't' || s === 's' || s === 'd' || s === 'm' || s === 're' || s === 've' || s === 'll';
}

export function isLeadingSlangApostropheWord(text) {
  let s = String(text || '').trim();
  if (!s) return false;
  if (isApostropheChar(s[0])) s = s.slice(1);
  s = stripTrailingSentencePunct(s).toLowerCase();
  return s === 'em' || s === 'cause' || s === 'cuz' || s === 'bout'
    || s === 'til' || s === 'till' || s === 'round' || s === 'n';
}

export function isClosingPunctuation(c) {
  return c === '\u201D' || c === '\u00BB' || c === ')' || c === ']' || c === '}' || c === '\uFF09';
}

export function isOpeningPunctuation(c) {
  return c === '\u201C' || c === '\u00AB' || c === '(' || c === '[' || c === '{' || c === '\uFF08';
}

export function classifyQuoteRoles(tokens) {
  const roles = new Array(tokens.length).fill(StandaloneQuoteRole.None);
  let inQuotes = false;
  for (let i = 0; i < tokens.length; i++) {
    const trimmed = String(tokens[i]?.text || '').trim();
    if (trimmed === '"') {
      if (!inQuotes) {
        const prevTrimmed = i > 0 ? String(tokens[i - 1]?.text || '').trim() : '';
        const hasWordBefore = prevTrimmed.length > 0 && isLetterOrNumber(prevTrimmed[prevTrimmed.length - 1]);
        const isLastToken = i === tokens.length - 1;
        if (isLastToken && hasWordBefore) {
          roles[i] = StandaloneQuoteRole.Closing;
          inQuotes = false;
        } else {
          roles[i] = StandaloneQuoteRole.Opening;
          inQuotes = true;
        }
      } else {
        roles[i] = StandaloneQuoteRole.Closing;
        inQuotes = false;
      }
    } else {
      for (const c of trimmed) {
        if (c === '"') inQuotes = !inQuotes;
      }
    }
  }
  return roles;
}

export function shouldAddSpaceBetweenTokens(
  tokText,
  nextTokText,
  afterNextTokText = '',
  prevTokText = '',
  currentQuoteRole = StandaloneQuoteRole.None,
  nextQuoteRole = StandaloneQuoteRole.None
) {
  if (!tokText || !nextTokText) return false;
  if (tokText.endsWith(' ') || nextTokText.startsWith(' ')) return false;

  const lastC = tokText[tokText.length - 1];
  const firstC = nextTokText[0];
  if (isCjkChar(lastC) || isCjkChar(firstC)) return false;

  const trimmedTok = tokText.trim();
  const trimmedNext = nextTokText.trim();
  const trimmedPrev = String(prevTokText || '').trim();
  const trimmedAfter = String(afterNextTokText || '').trim();

  const tokIsStandaloneApostrophe = trimmedTok.length === 1 && isApostropheChar(trimmedTok[0]);
  const nextIsStandaloneApostrophe = trimmedNext.length === 1 && isApostropheChar(trimmedNext[0]);

  if (currentQuoteRole === StandaloneQuoteRole.Opening) return false;
  if (nextQuoteRole === StandaloneQuoteRole.Closing) return false;
  if (currentQuoteRole === StandaloneQuoteRole.Closing) {
    return isLetterOrNumber(firstC) || isOpeningPunctuation(firstC) || isApostropheChar(firstC)
      || nextQuoteRole === StandaloneQuoteRole.Opening;
  }
  if (nextQuoteRole === StandaloneQuoteRole.Opening) {
    return isLetterOrNumber(lastC) || isClosingPunctuation(lastC) || lastC === ',' || lastC === ';' || lastC === ':';
  }

  if (tokIsStandaloneApostrophe) {
    if (!isLetterOrNumber(firstC)) return false;
    if (isContractionSuffix(trimmedNext) || isLeadingSlangApostropheWord(trimmedNext)) return false;
    return trimmedPrev.length > 0 && isLetterOrNumber(trimmedPrev[trimmedPrev.length - 1]);
  }

  if (nextIsStandaloneApostrophe) {
    return isLetterOrNumber(lastC) && isLeadingSlangApostropheWord(trimmedAfter);
  }

  if (lastC === '"' && trimmedTok.length > 1) {
    if (isLetterOrNumber(firstC) || isOpeningPunctuation(firstC) || isApostropheChar(firstC)
      || nextQuoteRole === StandaloneQuoteRole.Opening) {
      return true;
    }
  }
  if (firstC === '"' && trimmedNext.length > 1) {
    if (isLetterOrNumber(lastC) || isClosingPunctuation(lastC) || lastC === ',' || lastC === ';' || lastC === ':') {
      return true;
    }
  }

  if (isApostropheChar(lastC)) {
    if (!isContractionSuffix(trimmedNext) && (
      isLetterOrNumber(firstC) || isOpeningPunctuation(firstC) || firstC === '"'
      || nextQuoteRole === StandaloneQuoteRole.Opening
    )) {
      return true;
    }
  }

  if (isApostropheChar(firstC) && isLetterOrNumber(lastC)) {
    if (trimmedNext.length > 1 && !isContractionSuffix(trimmedNext)) return true;
  }

  if (isLetterOrNumber(lastC) && isLetterOrNumber(firstC)) return true;
  if (isLetterOrNumber(lastC) && isOpeningPunctuation(firstC)) return true;

  if (isClosingPunctuation(lastC)) {
    if (isLetterOrNumber(firstC) || isOpeningPunctuation(firstC) || isApostropheChar(firstC)) return true;
  }

  if (lastC === ',' || lastC === ';' || lastC === ':' || lastC === '!' || lastC === '?' || lastC === '.' || lastC === '\uFF0C') {
    if (isLetterOrNumber(firstC) || isApostropheChar(firstC) || isOpeningPunctuation(firstC)
      || firstC === '"' || nextQuoteRole === StandaloneQuoteRole.Opening) {
      return true;
    }
  }

  return false;
}

export function applyTokenSpacing(tokens) {
  const quoteRoles = classifyQuoteRoles(tokens);
  for (let i = 0; i < tokens.length - 1; i++) {
    const tok = tokens[i];
    const nextTok = tokens[i + 1];
    const afterNext = i + 2 < tokens.length ? tokens[i + 2].text : '';
    const prev = i > 0 ? tokens[i - 1].text : '';
    if (shouldAddSpaceBetweenTokens(tok.text, nextTok.text, afterNext, prev, quoteRoles[i], quoteRoles[i + 1])) {
      tok.text += ' ';
    }
  }
}
