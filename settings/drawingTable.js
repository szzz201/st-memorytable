/** 项目维护的人物表定义。调整列或规则时同步更新 schemaRevision。 */
import { readRowMacroEntries, readTextMacroEntries } from './macroConfiguration.js';
import { TABLE_SCHEMA_VERSION } from '../table/model/tableSchema.js';

export const DRAWING_TABLE = Object.freeze({
    schemaVersion: TABLE_SCHEMA_VERSION,
    schemaRevision: 3,
    id: 'tpl_sdchar_v3',
    name: '人物专用表格',
    note: '用于记录ai生图时所需要的人物的特征并在生图的时候使用，使用标准Danbooru标签系统',
    insertRule: '当出现新角色时，根据描述填入对应的Danbooru标签',
    updateRule: '当角色外观/穿着发生变化时',
    deleteRule: '',
    defaultEnabled: true,
    required: false,
    columns: Object.freeze([
        { key: 'name', label: '人物姓名', role: 'identity' },
        { key: 'voiceCategory', label: '人物音色', role: null },
        { key: 'knownCharacterTag', label: '已知角色标签', role: null },
        { key: 'hairColor', label: '头发颜色', role: null },
        { key: 'hairLength', label: '头发长度', role: null },
        { key: 'hairStyle', label: '头发发型', role: null },
        { key: 'bangsAndDetails', label: '刘海与细节（可选）', role: null },
        { key: 'eyeColor', label: '眼睛颜色', role: null },
        { key: 'eyeShape', label: '眼睛形状（可选）', role: null },
        { key: 'lips', label: '嘴唇（可选）', role: null },
        { key: 'facialFeatures', label: '面部标记（可选）', role: null },
        { key: 'ageAppearance', label: '年龄感', role: null },
        { key: 'bodyType', label: '体型', role: null },
        { key: 'breasts', label: '胸部', role: null },
        { key: 'hips', label: '臀部（可选）', role: null },
        { key: 'height', label: '身高（可选）', role: null },
        { key: 'skinColor', label: '肤色', role: null },
        { key: 'raceFeatures', label: '种族特征（可选）', role: null },
        { key: 'bodyMarkings', label: '身体标记（可选）', role: null },
        { key: 'topwear', label: '上装（可选）', role: null },
        { key: 'bottomwear', label: '下装（可选）', role: null },
        { key: 'onepieceOuterwear', label: '连体/外套（可选）', role: null },
        { key: 'bra', label: '胸罩（可选）', role: null },
        { key: 'panties', label: '内裤（可选）', role: null },
        { key: 'legwear', label: '腿部/袜子（可选）', role: null },
        { key: 'shoes', label: '鞋子', role: null },
        { key: 'headFaceAccessory', label: '头/面部配饰（可选）', role: null },
        { key: 'neckAccessory', label: '颈部配饰（可选）', role: null },
        { key: 'handWristAccessory', label: '手/腕配饰（可选）', role: null },
        { key: 'waistAccessory', label: '腰部配饰（可选）', role: null },
        { key: 'legFootAccessory', label: '腿/足配饰（可选）', role: null },
    ].map(Object.freeze)),
});

/** 部位宏写作“人物名:部位名”。 */
export const PART_MACRO_SEPARATOR = ':';

/** 按列标识选取绘图属性，别名用斜线分隔。 */
export const PART_MACROS = Object.freeze(readRowMacroEntries([
    {
        aliases: '全身/整体/身体',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'bangsAndDetails', 'eyeColor', 'eyeShape', 'lips', 'facialFeatures', 'ageAppearance', 'bodyType', 'breasts', 'hips', 'height', 'skinColor', 'raceFeatures', 'bodyMarkings', 'topwear', 'bottomwear', 'onepieceOuterwear', 'bra', 'panties', 'legwear', 'shoes', 'headFaceAccessory', 'neckAccessory', 'handWristAccessory', 'waistAccessory', 'legFootAccessory'],
    },
    {
        aliases: '上半身/上身',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'bangsAndDetails', 'eyeColor', 'eyeShape', 'lips', 'facialFeatures', 'ageAppearance', 'bodyType', 'breasts', 'skinColor', 'raceFeatures', 'bodyMarkings', 'topwear', 'onepieceOuterwear', 'bra', 'headFaceAccessory', 'neckAccessory', 'handWristAccessory'],
    },
    {
        aliases: '下半身/下身',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'hips', 'height', 'skinColor', 'raceFeatures', 'bodyMarkings', 'bottomwear', 'onepieceOuterwear', 'panties', 'legwear', 'shoes', 'waistAccessory', 'legFootAccessory'],
    },
    {
        aliases: '面部/脸部/脸',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'bangsAndDetails', 'eyeColor', 'eyeShape', 'lips', 'facialFeatures', 'ageAppearance', 'skinColor', 'raceFeatures', 'topwear', 'onepieceOuterwear', 'headFaceAccessory'],
    },
    {
        aliases: '眼部/眼睛/双眼',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'bangsAndDetails', 'eyeColor', 'eyeShape', 'facialFeatures', 'ageAppearance', 'skinColor', 'raceFeatures', 'topwear', 'onepieceOuterwear', 'headFaceAccessory'],
    },
    {
        aliases: '唇部/嘴唇/嘴部',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'bangsAndDetails', 'eyeColor', 'eyeShape', 'lips', 'facialFeatures', 'ageAppearance', 'skinColor', 'raceFeatures', 'topwear', 'onepieceOuterwear', 'headFaceAccessory'],
    },
    {
        aliases: '耳朵/耳部',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'bangsAndDetails', 'facialFeatures', 'ageAppearance', 'skinColor', 'raceFeatures', 'topwear', 'onepieceOuterwear', 'headFaceAccessory'],
    },
    {
        aliases: '颈部/脖子/后颈',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'facialFeatures', 'ageAppearance', 'bodyType', 'skinColor', 'topwear', 'onepieceOuterwear', 'neckAccessory'],
    },
    {
        aliases: '手部/手/双手',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'skinColor', 'topwear', 'onepieceOuterwear', 'handWristAccessory'],
    },
    {
        aliases: '肩膀/肩部/锁骨',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'facialFeatures', 'ageAppearance', 'bodyType', 'breasts', 'skinColor', 'topwear', 'onepieceOuterwear', 'bra', 'neckAccessory'],
    },
    {
        aliases: '腋窝/腋下',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'ageAppearance', 'bodyType', 'breasts', 'skinColor', 'topwear', 'onepieceOuterwear', 'bra'],
    },
    {
        aliases: '胸部/胸/胸口',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'ageAppearance', 'bodyType', 'breasts', 'skinColor', 'topwear', 'onepieceOuterwear', 'bra', 'neckAccessory'],
    },
    {
        aliases: '背部/后背',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'ageAppearance', 'bodyType', 'skinColor', 'topwear', 'onepieceOuterwear', 'bra'],
    },
    {
        aliases: '腹部/小腹/肚子',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'skinColor', 'topwear', 'bottomwear', 'onepieceOuterwear', 'panties', 'waistAccessory'],
    },
    {
        aliases: '腰部/腰',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'skinColor', 'topwear', 'bottomwear', 'onepieceOuterwear', 'panties', 'waistAccessory'],
    },
    {
        aliases: '臀部/臀',
        columnKeys: ['knownCharacterTag', 'hairColor', 'hairLength', 'hairStyle', 'ageAppearance', 'bodyType', 'hips', 'skinColor', 'bottomwear', 'onepieceOuterwear', 'panties', 'legwear', 'waistAccessory', 'legFootAccessory'],
    },
    {
        aliases: '私处/阴部',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'hips', 'skinColor', 'raceFeatures', 'bottomwear', 'onepieceOuterwear', 'panties', 'legwear', 'legFootAccessory'],
    },
    {
        aliases: '肛门/肛部',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'hips', 'skinColor', 'raceFeatures', 'bottomwear', 'onepieceOuterwear', 'panties', 'legwear', 'legFootAccessory'],
    },
    {
        aliases: '大腿/腿根',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'hips', 'skinColor', 'bottomwear', 'onepieceOuterwear', 'panties', 'legwear', 'waistAccessory', 'legFootAccessory'],
    },
    {
        aliases: '腿部/腿/双腿',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'height', 'skinColor', 'bottomwear', 'onepieceOuterwear', 'legwear', 'shoes', 'legFootAccessory'],
    },
    {
        aliases: '脚踝/足踝',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'skinColor', 'onepieceOuterwear', 'legwear', 'shoes', 'legFootAccessory'],
    },
    {
        aliases: '足部/脚部/双脚',
        columnKeys: ['knownCharacterTag', 'ageAppearance', 'bodyType', 'skinColor', 'onepieceOuterwear', 'legwear', 'shoes', 'legFootAccessory'],
    },
], DRAWING_TABLE.columns).map(({ aliases, columnKeys }) =>
    Object.freeze({ aliases, columnKeys: Object.freeze(columnKeys) })));

/** 部位特写的负面提示词，以高权重排除远离该部位的身体结构。名称对应部位宏加 UC。 */
export const PART_UC_MACROS = Object.freeze(readTextMacroEntries([
    { aliases: '上半身UC/上身UC', value: '5::feet,toes,soles,lower body,legs,thighs,knees,pussy,ass,shoes,boots,heels::' },
    { aliases: '下半身UC/下身UC', value: '5::face,head,hair,eyes,upper body,breasts,nipples,shoulders::' },
    { aliases: '面部UC/脸部UC/脸UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel,breasts,nipples::' },
    { aliases: '眼部UC/眼睛UC/双眼UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel,breasts,nipples::' },
    { aliases: '唇部UC/嘴唇UC/嘴部UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel,breasts,nipples::' },
    { aliases: '耳朵UC/耳部UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel,breasts,nipples::' },
    { aliases: '颈部UC/脖子UC/后颈UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel::' },
    { aliases: '手部UC/手UC/双手UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel::' },
    { aliases: '肩膀UC/肩部UC/锁骨UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel::' },
    { aliases: '腋窝UC/腋下UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,navel,face,head::' },
    { aliases: '胸部UC/胸UC/胸口UC', value: '5::lower body,legs,thighs,knees,feet,toes,soles,shoes,boots,pussy,ass,face,head::' },
    { aliases: '背部UC/后背UC', value: '5::face,head,eyes,feet,toes,soles,shoes,boots,pussy,breasts,nipples,navel::' },
    { aliases: '腹部UC/小腹UC/肚子UC', value: '5::face,head,eyes,hair,feet,toes,soles,shoes,boots,shoulders::' },
    { aliases: '腰部UC/腰UC', value: '5::face,head,eyes,hair,feet,toes,soles,shoes,boots,shoulders::' },
    { aliases: '臀部UC/臀UC', value: '5::face,head,eyes,hair,upper body,breasts,nipples,shoulders,feet,toes,soles,shoes,boots::' },
    { aliases: '私处UC/阴部UC', value: '5::face,head,eyes,hair,upper body,breasts,nipples,shoulders,feet,toes,soles,shoes,boots::' },
    { aliases: '肛门UC/肛部UC', value: '5::face,head,eyes,hair,upper body,breasts,nipples,shoulders,feet,toes,soles,shoes,boots::' },
    { aliases: '大腿UC/腿根UC', value: '5::face,head,eyes,hair,upper body,breasts,nipples,shoulders,feet,toes,soles,shoes,boots::' },
    { aliases: '腿部UC/腿UC/双腿UC', value: '5::face,head,eyes,hair,upper body,breasts,nipples,shoulders::' },
    { aliases: '脚踝UC/足踝UC', value: '5::face,head,eyes,hair,upper body,breasts,nipples,shoulders,pussy,ass,navel::' },
    { aliases: '足部UC/脚部UC/双脚UC', value: '5::face,head,eyes,hair,upper body,breasts,nipples,shoulders,pussy,ass,navel,thighs::' },
]).map(Object.freeze));
