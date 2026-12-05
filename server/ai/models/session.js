export class CookingSession {
  constructor(recipe) {
    this.recipe = recipe;
    this.currentStep = 0;
    this.completedSteps = [];
    this.startedAt = new Date();
  }
}