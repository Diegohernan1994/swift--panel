/**
 * Automatic Bilingual Translation Engine (ES <-> EN) for Swift Command Desk.
 * Priority:
 *  1. OpenAI GPT-4o-mini (when OPENAI_API_KEY is configured)
 *  2. Neural GTX Translator (preserves @mentions and URLs automatically, zero key required)
 *  3. Offline agency dictionary fallback (for isolated / air-gapped tests)
 */

import { sanitizeText } from './_ops_security.js';

const LOCAL_DICTIONARY_EN_TO_ES = [
  [/\bgood morning team\b/gi, 'buenos días equipo'],
  [/\bgood morning\b/gi, 'buenos días'],
  [/\bhello team\b/gi, 'hola equipo'],
  [/\bhi team\b/gi, 'hola equipo'],
  [/\bhi guys\b/gi, 'hola chicos'],
  [/\bhey team\b/gi, 'hola equipo'],
  [/\bplease check\b/gi, 'por favor revisen'],
  [/\bplease review\b/gi, 'por favor revisen'],
  [/\bplease\b/gi, 'por favor'],
  [/\bthank you\b/gi, 'gracias'],
  [/\bthanks\b/gi, 'gracias'],
  [/\bgreat work\b/gi, 'excelente trabajo'],
  [/\bgreat job\b/gi, 'muy buen trabajo'],
  [/\bi uploaded\b/gi, 'subí'],
  [/\bi shared\b/gi, 'compartí'],
  [/\bi need\b/gi, 'necesito'],
  [/\bwe need\b/gi, 'necesitamos'],
  [/\bcan you\b/gi, 'pueden'],
  [/\blet me know\b/gi, 'avísenme'],
  [/\badd\b/gi, 'agregar'],
  [/\bdesign\b/gi, 'diseñar'],
  [/\bprepare\b/gi, 'preparar'],
  [/\bconfigure\b/gi, 'configurar'],
  [/\bverify\b/gi, 'verificar'],
  [/\bwebsite footer\b/gi, 'footer del sitio web'],
  [/\boffice address\b/gi, 'dirección de oficina'],
  [/\bad creatives\b/gi, 'creativos publicitarios'],
  [/\bcampaign setup\b/gi, 'configuración de campaña'],
  [/\bcampaign\b/gi, 'campaña'],
  [/\bonce ready\b/gi, 'una vez listo'],
  [/\bpass deliverables to\b/gi, 'pasar entregables a'],
  [/\bready for your review\b/gi, 'listo para tu revisión'],
  [/\bwaiting for approval\b/gi, 'esperando aprobación'],
  [/\burgent\b/gi, 'urgente'],
  [/\btomorrow\b/gi, 'mañana'],
  [/\btoday\b/gi, 'hoy'],
  [/\bthis afternoon\b/gi, 'esta tarde'],
];

const LOCAL_DICTIONARY_ES_TO_EN = [
  [/\bbuenos días equipo\b/gi, 'good morning team'],
  [/\bbuenos dias equipo\b/gi, 'good morning team'],
  [/\bbuenos días\b/gi, 'good morning'],
  [/\bbuenos dias\b/gi, 'good morning'],
  [/\bhola equipo\b/gi, 'hello team'],
  [/\bhola chicos\b/gi, 'hi guys'],
  [/\bhola a todos\b/gi, 'hello everyone'],
  [/\bpor favor revisen\b/gi, 'please check'],
  [/\bpor favor\b/gi, 'please'],
  [/\bmuchas gracias\b/gi, 'thank you very much'],
  [/\bgracias\b/gi, 'thanks'],
  [/\bexcelente trabajo\b/gi, 'great work'],
  [/\bya subí\b/gi, 'I already uploaded'],
  [/\bsubí las\b/gi, 'I uploaded the'],
  [/\bsubí los\b/gi, 'I uploaded the'],
  [/\bsubí\b/gi, 'I uploaded'],
  [/\bcompartí\b/gi, 'I shared'],
  [/\bnecesito\b/gi, 'I need'],
  [/\bnecesitamos\b/gi, 'we need'],
  [/\bavísenme\b/gi, 'let me know'],
  [/\bavisenme\b/gi, 'let me know'],
  [/\blisto para revisar\b/gi, 'ready for review'],
  [/\blistas para tu aprobación\b/gi, 'ready for your approval'],
  [/\bapenas me des el ok\b/gi, 'as soon as you approve'],
  [/\bse las paso a\b/gi, 'I will hand them off to'],
  [/\bme confirmás si\b/gi, 'can you confirm if'],
  [/\bya terminé\b/gi, 'I already finished'],
  [/\bterminé\b/gi, 'I finished'],
  [/\bdiseños nuevos\b/gi, 'new designs'],
  [/\bdiseños\b/gi, 'designs'],
  [/\bcampaña\b/gi, 'campaign'],
  [/\bagregar\b/gi, 'add'],
  [/\bdiseñar\b/gi, 'design'],
  [/\bpreparar\b/gi, 'prepare'],
  [/\bconfigurar\b/gi, 'configure'],
  [/\bverificar\b/gi, 'verify'],
  [/\burgente\b/gi, 'urgent'],
  [/\bmañana\b/gi, 'tomorrow'],
  [/\bhoy\b/gi, 'today'],
  [/\besta tarde\b/gi, 'this afternoon'],
];

export function detectTextLanguage(text, fallback = 'es') {
  const s = String(text || '').toLowerCase();
  if (/[áéíóúñ¿¡]/.test(s)) return 'es';
  const esHits = (
    s.match(
      /\b(hola|equipo|para|con|las|los|una|que|por|favor|gracias|listo|subi|terminé|diseño|campaña|hoy|mañana|este|esta|estos|pero|como|cuando|donde|ya|sin|muy|bien|todo|todos)\b/g
    ) || []
  ).length;
  const enHits = (
    s.match(
      /\b(hello|good|morning|team|please|check|thanks|ready|with|the|for|today|tomorrow|need|update|review|this|that|already|finished|clean|without)\b/g
    ) || []
  ).length;
  if (enHits > esHits) return 'en';
  if (esHits > enHits) return 'es';
  return fallback === 'en' ? 'en' : 'es';
}

export async function translateTextSmart(env, text, targetLang = 'es', explicitSourceLang = '') {
  const clean = sanitizeText(text, 4000);
  if (!clean) return '';
  const sourceLang = explicitSourceLang || detectTextLanguage(clean, targetLang === 'en' ? 'es' : 'en');
  if (sourceLang === targetLang) return clean;

  const apiKey = env?.OPENAI_API_KEY ? String(env.OPENAI_API_KEY).trim() : '';

  if (apiKey) {
    try {
      const sys =
        targetLang === 'en'
          ? 'Translate the following digital marketing agency task/message into natural, concise US English. Keep @mentions, URLs, and brand names intact. Return ONLY the translated text.'
          : 'Traduce la siguiente tarea o mensaje de agencia digital al español profesional y claro. Conserva intactas las @menciones, URLs y nombres de marcas. Devuelve ÚNICAMENTE el texto traducido.';
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          temperature: 0.1,
          max_tokens: 700,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content: clean },
          ],
        }),
        signal: AbortSignal.timeout(10000),
      });
      if (res.ok) {
        const data = await res.json();
        const out = data?.choices?.[0]?.message?.content?.trim();
        if (out) return out;
      }
    } catch {}
  }

  if (env?.DISABLE_OUTBOUND_TRANSLATE !== '1') {
    try {
      const tokens = [];
      const masked = clean.replace(
        /(https?:\/\/[^\s]+|@(?:all|todos|equipo|team|seda|gabriel|giuliano|diego)\b)/gi,
        (m) => {
          const idx = tokens.length;
          tokens.push(m);
          return `__TK${idx}__`;
        }
      );
      const gtxUrl =
        `https://translate.googleapis.com/translate_a/single?client=gtx&sl=${encodeURIComponent(sourceLang)}` +
        `&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(masked)}`;
      const res = await fetch(gtxUrl, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data?.[0])) {
          let joined = data[0].map((seg) => seg?.[0] || '').join('').trim();
          joined = joined.replace(/__TK(\d+)__/gi, (_, n) => tokens[Number(n)] || '');
          if (joined) return joined;
        }
      }
    } catch {}
  }

  let out = clean;
  const rules = targetLang === 'en' ? LOCAL_DICTIONARY_ES_TO_EN : LOCAL_DICTIONARY_EN_TO_ES;
  for (const [re, rep] of rules) {
    out = out.replace(re, rep);
  }
  const tag = targetLang === 'en' ? '[EN]' : '[ES]';
  return out === clean ? `${tag} ${clean}` : out;
}

export async function translateBilingualPair(env, text, authorDefaultLang = 'es') {
  const clean = sanitizeText(text, 4000);
  if (!clean) return { source_lang: authorDefaultLang, body_en: '', body_es: '' };
  const sourceLang = detectTextLanguage(clean, authorDefaultLang);
  const targetLang = sourceLang === 'en' ? 'es' : 'en';
  const translated = await translateTextSmart(env, clean, targetLang, sourceLang);
  return {
    source_lang: sourceLang,
    body_en: sourceLang === 'en' ? clean : translated,
    body_es: sourceLang === 'es' ? clean : translated,
  };
}
