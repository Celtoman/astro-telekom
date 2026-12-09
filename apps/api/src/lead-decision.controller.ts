import { BadRequestException, Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { AdminTokenGuard, MachineOnly } from './admin-token.guard';
import { LeadDecisionService } from './lead-decision.service';

@Controller('internal/lead-decisions')
@UseGuards(AdminTokenGuard)
@MachineOnly()
export class LeadDecisionController {
  constructor(private readonly decisions: LeadDecisionService) {}

  @Post('reconcile')
  reconcile() {
    return this.decisions.reconcilePending();
  }

  @Post(':id')
  process(@Param('id') id: string, @Body() body: { attemptNumber?: number }) {
    const attemptNumber = body?.attemptNumber === undefined ? 1 : body.attemptNumber;
    if (!Number.isSafeInteger(attemptNumber) || attemptNumber < 1) {
      throw new BadRequestException('Некорректный номер попытки проверки');
    }
    return this.decisions.process(id, attemptNumber);
  }
}
