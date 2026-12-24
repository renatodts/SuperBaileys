export const storePeople = {
  title: 'People of the store',
  // the list
  waitingOne: '1 person to link',
  waitingMany: '{n} people to link',
  linkedOne: '1 person linked',
  linkedMany: '{n} people linked',
  noneLinked: 'Nobody linked',
  intro:
    'Choose who each person of the store is in this panel. The sales made in the store go to that user.',
  whoIs: 'Who {name} is here',
  choose: 'Choose who this is',
  nobody: "Doesn't use this panel",
  userWithEmail: '{name} ({email})',
  salesNone: 'No sales in the store',
  salesOne: '1 sale in the store',
  salesMany: '{n} sales in the store',
  left: 'Left the store',
  empty: 'Nobody here yet',
  emptyHint:
    'The people of the store show up here automatically, at the latest with their first sale.',
  couldntLoad: "Couldn't load the people of the store.",
  couldntSave: "Couldn't save who {person} is. Try again.",
  notMember: 'This user no longer works in this workspace. Choose another one.',
  // what a choice did
  linkedTo: '{person} is {user} here.',
  setNobody: "{person} doesn't use this panel.",
  movedOne: '1 sale changed owner.',
  movedMany: '{n} sales changed owner.',
  // the alert
  alertTitle: 'Link {names}, from the store, to a user of this panel',
  alertTitleMany: 'Link {names}, from the store, to users of this panel',
  alertText: "Sales made there have no owner here and don't show in “Only mine”.",
  link: 'Link people',
  namesTwo: '{a} and {b}',
  namesAndMore: '{a}, {b} and {n} more',
  // history
  auditLinked: '{who} linked {person}, of the store, to {user}{where}',
  auditByEmail: '{person}, of the store, was linked to {user} by e-mail{where}',
  auditNobody: "{who} said that {person}, of the store, doesn't use this panel{where}",
  dealOwner: '{user} now owns the deal, because the sale in the store was theirs',
  dealNoOwner:
    'The deal has no owner any more: who made the sale in the store does not use this panel',
} as const;
