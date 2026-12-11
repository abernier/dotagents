# Look: <name>

A look is one film style, written as the values the steps of the device-reel
skill read. To add one, copy this file to `<name>.md` (lower case, digits and
hyphens) in the look source it belongs to, and fill every field with a value.
The sources and their order are in "Looks", in the skill's `SKILL.md`.

A look may be private: this folder is for styles free to publish, and a
recipe that is someone else's, or a client's guidelines, belongs in a private
source. Give the style's origin in one line when it is someone else's.

## Film

| Field         | What to give                                              |
| ------------- | --------------------------------------------------------- |
| Film length   | the range a film of this style runs, in seconds           |
| Shot count    | the range of shots in a film                              |
| Shot length   | the range one shot runs, in seconds                       |
| Sound         | whether the film has a sound track, and of what kind      |
| Text on film  | what text may appear over the picture                     |
| End card      | whether there is one, what it shows, how the film reaches it |
| Delivery test | one line: the question every frame must pass before delivery |

## Studio and light

| Field    | What to give                                                   |
| -------- | -------------------------------------------------------------- |
| Backdrop | the set the devices sit in: shape, colour, material            |
| Lights   | each light: kind, size, power, position, tint, what it is for  |
| World    | the environment or HDRI, its strength, what it contributes     |
| Exposure | the level a reference surface of the set must read             |
| Devices  | how the models are arranged and how large they sit in frame    |

## Colour

| Field        | What to give                                                |
| ------------ | ----------------------------------------------------------- |
| Screens      | emission & glass reflection rule (pure black BSDF base, subtle specular, per-polarity emission) |
| Tone mapping | the view transform and verified Blender look (e.g. `AgX` + `AgX - Medium High Contrast`) |

## Camera

| Field     | What to give                                                   |
| --------- | -------------------------------------------------------------- |
| Lenses    | the focal length for each type of shot (wide, close, detail)   |
| Apertures | the f-stop and the distance to the screen, per type of shot    |
| Focus     | what each shot focuses on                                      |

## Motion limits

| Field            | What to give                                            |
| ---------------- | ------------------------------------------------------- |
| Aim travel       | how far the aim point may move in a shot                |
| Swing            | how many degrees the camera may turn around the screen  |
| Distance         | how much the camera's distance may change in a shot     |
| Speed profile    | how a move starts and ends inside a shot                |
| Device movement  | how far a device itself may lift, tilt or turn          |

## Cuts

| Field       | What to give                                                 |
| ----------- | ------------------------------------------------------------ |
| Transition  | how one shot gives way to the next                           |
| Coverage    | how the camera's side or angle changes from shot to shot     |
| Open, close | how the film's first and last shots move                     |
| Lead-in     | the time a shot leaves before its action                     |

## Screen footage

| Field         | What to give                                               |
| ------------- | ---------------------------------------------------------- |
| Capture scale | the pixel ratio the interface is captured at               |
| Pointer       | how the pointer travels and how long a move takes          |
| Typing        | the typing pace                                            |
| Data          | what the app's content must look like                      |

## Render

| Field    | What to give                                                    |
| -------- | --------------------------------------------------------------- |
| Animatic | samples and resolution percentage with the brief's draft engine |
| Test     | samples and resolution percentage of a test frame               |
| Final    | samples and resolution percentage with the brief's final engine |
