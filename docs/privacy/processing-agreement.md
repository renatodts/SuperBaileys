# Model of a data processing agreement

A starting point for the contract between a company (controller) and who runs SuperBaileys for it (processor): GDPR article 28(3), LGPD article 39.

| Section                                            | What                              |
| -------------------------------------------------- | --------------------------------- |
| [Before you use it](#before-you-use-it)            | What to check and fill in         |
| [Agreement](#agreement)                            | The clauses                       |
| [Annex 1: processing](#annex-1-processing)         | What data, whose and for how long |
| [Annex 2: security](#annex-2-security)             | The measures                      |
| [Annex 3: sub-processors](#annex-3-sub-processors) | Who else receives data            |

## Before you use it

**This is a model, not legal advice. Have a lawyer of your country check it before anybody signs.** Fill in what is in `[brackets]` and remove what does not
apply. Promise only what you do: the annexes describe the software, and your hosting, backups and people are yours to describe.

## Agreement

Between **[company]**, [registration number, address], the _controller_, and **[operator]**, [registration number, address], the _processor_.

1. **Object.** The processor hosts and runs SuperBaileys so that the controller can serve and sell to its customers on WhatsApp. Annex 1 describes the
   processing. This agreement lasts as long as the main contract.
2. **Instructions.** The processor processes personal data only on documented instructions of the controller, which are this agreement, the settings
   the controller chooses in the panel and written requests, also about transfers to other countries. If a law obliges it to do something else, it tells
   the controller first, unless that law forbids it. It tells the controller at once when an instruction seems to break data protection law.
3. **Confidentiality.** Only people who need it have access, and each one is bound to confidentiality.
4. **Security.** The processor applies the measures of annex 2 and does not lower them.
5. **Sub-processors.** The controller authorizes the ones of annex 3. The processor tells it of any addition or replacement [30] days before, and the controller may
   object. Each sub-processor is bound by contract to the same duties, and the processor answers to the controller for them.
6. **Transfers.** Data leaves [Brazil / the European Economic Area] only to the countries of annex 3, with the safeguard named there.
7. **Rights of people.** The processor passes on within [2] business days any request it receives and does not answer it by itself. With the panel the controller can
   give a copy, correct, erase, stop the use of AI and register the request; the processor helps where the panel is not enough.
8. **Incidents.** The processor tells the controller of a personal data breach without undue delay, at most [24] hours after it knows of it, with
   what it knows of the nature, the people and data affected, the likely consequences and the measures, and completes it as it learns more.
9. **Help.** The processor helps the controller with security, notices of incidents, impact assessments and consultations with the authority, given what
   it knows and the nature of the processing.
10. **End.** At the end the processor, as the controller chooses, returns or deletes all personal data within [30] days, and deletes the copies in backups
    within [90] days, unless a law makes it keep them. It confirms the deletion in writing.
11. **Proof.** The processor gives the controller what it needs to show that this agreement is kept, and allows and helps with audits, by the controller or somebody it
    names, with [15] days of notice and in working hours.
12. **Law.** [Law and court.] If this agreement and the main contract differ on personal data, this one counts.

[Place, date and signatures]

## Annex 1: processing

| Item           | Description                                                                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Purpose        | customer service and sales on WhatsApp [and others]                                                                                                              |
| Operations     | receiving, storing, showing, sending, automatic answers, [answers and transcription by AI], deleting                                                             |
| People         | customers and other contacts, members of WhatsApp groups, the controller's team                                                                                  |
| Data           | name, phone, WhatsApp ids, photo, messages, audios, images, files, fields the company created, deals and orders; of the team, name, e-mail and what each one did |
| Sensitive data | [none is asked for; people may write it in messages]                                                                                                             |
| Kept for       | [the time chosen in Settings → Privacy]                                                                                                                          |

The record that **Download record** makes in the panel has these items for one workspace, and can be attached here.

## Annex 2: security

- Access by role, with a personal account for each user.
- Data of each workspace separated in the database by row-level security.
- Passwords as hashes; keys of other systems and WhatsApp sessions encrypted.
- Technical logs without the text of messages, and an audit log of what the team does.
- [HTTPS in front of the panel.] [Encrypted disks and storage.] [Backups: how often, where, for how long, and when a restore was last tested.]
  [Who has access to the server, and how.] [How updates are applied.]

## Annex 3: sub-processors

| Name               | Service                                                           | Country | What allows the transfer |
| ------------------ | ----------------------------------------------------------------- | ------- | ------------------------ |
| [hosting]          | servers, database and files                                       |         |                          |
| [AI provider]      | answers of the agents [, transcription and knowledge base search] |         |                          |
| [backup or e-mail] |                                                                   |         |                          |

WhatsApp carries the messages under its own terms with the controller. The controller's own systems, such as its online store, are not sub-processors.
