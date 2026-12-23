export const storeMessages = {
  title: 'Messages from the store',
  about:
    "The store's team can send a WhatsApp message from its own panel. It goes by your number and shows in the conversation, marked as sent by the store.",
  number: 'WhatsApp number for new conversations',
  numberHint:
    'Whoever already has a conversation gets it by the number of that conversation. If the number is disconnected, nothing is sent and the store is told.',
  noNumber: 'None: only who already has a conversation receives',
  numberGone: 'A number that is no longer here',
  testNumbers: 'WhatsApp test numbers',
  testNumbersHint:
    'One on each line. This is a test panel: only these numbers receive what the store asks for.',
  invalidNumbers: 'Check the test numbers: one valid phone on each line, up to 50.',
  invalidNumber: 'This number no longer belongs to the workspace. Choose another one.',
  tell: 'Tell the store what happened to each message',
  tellHint:
    'Turn it on only when whoever takes care of the store says that it already receives this. Only messages asked for after that are told.',
  // in the conversation
  sentByStore: 'Sent by the store, by {name}',
  // events
  asked: 'Message asked for by the store',
  result: 'What happened to a message',
  conversation: 'Conversation {id}',
  storeSaysWhy: 'Whoever asked for it in the store saw the reason.',
  // why it was refused
  invalid: 'A field of the request was wrong.',
  noWhatsapp: 'The contact has no WhatsApp number.',
  notOnWhatsapp: 'The number is not on WhatsApp.',
  lookupLimit: 'The limit of new numbers looked up on WhatsApp today was reached.',
  lookupFailed: 'WhatsApp did not say whether the number has an account.',
  testNumberOnly: 'The number is not in the list of test numbers.',
  expired: 'It was asked for more than 10 minutes before it arrived.',
  disconnected: 'The WhatsApp number was disconnected, or none was chosen for new conversations.',
  refusedResult: 'The store did not accept this news.',
  // audit
  changed: '{who} changed the messages from the store ({parts}){where}',
  partNumber: 'number for new conversations',
  partTest: 'test numbers',
  partTellOn: 'the store is told of each message',
  partTellOff: 'the store is no longer told of each message',
} as const;
