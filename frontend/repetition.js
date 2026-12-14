// Compare only whole utterances. An overlapping phrase or topic is not enough.
const speaker=/(?:克劳德|科德克斯|杰米尼|缪斯|claude|codex|gemini|muse)(?:刚才)?(?=的(?:观点|看法|意见|建议)|说[得的])/g;
const assent=/^(?:嗯|啊|对的?|是的|好的?|没错|确实|明白了?|收到|谢谢你?|完全正确|就是这样|就是这个意思|我也是这个意思|我也是这么想的|我也这么觉得|(?:我也?)?(?:完全|非常)?(?:同意|赞同|认可)(?:这个观点|这个方案|你的(?:看法|观点|意见|建议))?|ok(?:ay)?|yes|exactly|agreed|iagree|right|thanks)+$/;
const lead=/^(?:(?:嗯|好的?|对的?|没错|确实|是的|我也?同意|我也?赞同|正如|就像|也就是说|换句话说|简单来说|我觉得|我认为)|(?:克劳德|科德克斯|杰米尼|缪斯|claude|codex|gemini|muse|你|他|她|大家)(?:刚才)?(?:提到的?|说的?|讲的?))+/;
const question=/[?？]|(?:吗|呢|么|是不是|行不行|对不对)[。！.\s]*$|为什么|怎么|是否|能否|可否|谁|几时|多少/;

function clean(text) {
  // Preserve signs, units, decimals and English word boundaries.
  return text.normalize('NFKC').toLowerCase().trim().replace(/[。!,、;:]+|\.(?!\d)/g,'')
    .replace(/\s+/g,' ').replace(/(?<=\p{Script=Han}) | (?=\p{Script=Han})/gu,'');
}

function content(raw) {
  return raw.replace(lead,'').replace(/^(?:我们|大家|咱们)/,'')
    .replace(/然后再|之后再|接着再/g,'再').replace(/存储在|保存在/g,'存在');
}

export function repetition(text,history) {
  if (!text || question.test(text)) return '';
  const raw=clean(text);
  if (!raw) return '';
  if (raw.length<=20) {
    const reply=raw.replace(/ /g,'').replace(speaker,'你')
      .replace(/^(?:嗯|对|是的|确实|没错|好的|我觉得|我认为)*(?:你|大家)?说[得的](?:很|非常|完全)?对/,'对');
    if (assent.test(reply)) return '附和';
  }
  const body=content(raw);
  if (body.length<4 || /但是|不过|然而|相反|不同|另外|还有|补充|除非|如果|否则|改为|改成|纠正/.test(body)) return '';
  return history.some(prior=>!question.test(prior) && content(clean(prior))===body) ? '复述' : '';
}
